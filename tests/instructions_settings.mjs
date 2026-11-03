import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../app/web/src/main.js', import.meta.url), 'utf8');
function between(start, end, from = 0) {
  const a = source.indexOf(start, from);
  const b = source.indexOf(end, a + start.length);
  assert.ok(a >= 0 && b > a, `Missing settings code: ${start}`);
  return source.slice(a, b);
}
const settingsCode = between('// Settings\n', '\nlet modelTicket');
const instructionsCode = between('async function loadInstructions()', '\nfunction providerStateLine');
const handlers = between('  // Settings\n', '  wireAppearance();', source.indexOf('function wire()'));

function setup(motion = 'none') {
  const nodes = new Map();
  const $ = (selector) => {
    if (!nodes.has(selector)) {
      const listeners = new Map();
      nodes.set(selector, {
        value: '', textContent: '', open: false, hidden: false,
        style: { setProperty() {} }, classList: { add() {}, remove() {}, toggle() {} },
        showModal() { this.open = true; }, close() { this.open = false; },
        addEventListener(type, fn) { listeners.set(type, [...(listeners.get(type) || []), fn]); },
        dispatchEvent(event) {
          this[`on${event.type}`]?.(event);
          for (const fn of listeners.get(event.type) || []) fn.call(this, event);
          return !event.defaultPrevented;
        },
      });
    }
    return nodes.get(selector);
  };
  let stored = 'Saved custom instructions';
  let answer = false;
  const prompts = [];
  const timers = [];
  const confirm = (message) => { prompts.push(message); return answer; };
  const context = vm.createContext({
    $, S: { appearance: { motion } },
    document: { querySelector: () => ({ classList: { toggle() {} }, scrollTop: 0 }), querySelectorAll: () => [] },
    window: { confirm }, confirm,
    closePickers() {}, closeMenus() {}, loadState: async () => {}, fillProviderForm() {}, renderAppearance() {},
    saveProvider() {}, showFound() {}, keyHint() {}, loadFormModels() {},
    setTimeout(fn) { timers.push(fn); }, clearTimeout() {},
    api: async (route, body) => {
      if (route === 'instructions/save') stored = body.text.trim() || 'Default instructions';
      else assert.equal(route, 'instructions/get');
      return { text: stored, custom: stored !== 'Default instructions' };
    },
  });
  vm.runInContext(`${settingsCode}\n${instructionsCode}\n${handlers}`, context);
  return {
    $, prompts, stored: () => stored,
    confirm(value) { answer = value; },
    runTimers() { for (const fn of timers.splice(0)) fn(); },
    open: () => $('#open-settings').onclick(),
    async close(method) {
      if (method === 'button') await $('#settings-close').onclick();
      else {
        const event = { type: 'cancel', defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
        if ($('#settings').dispatchEvent(event)) $('#settings').close();
      }
    },
  };
}

test('accepted discard is confirmed only once while animated close is pending', async () => {
  const s = setup('full');
  await s.open();
  s.$('#instructions').value = 'Unsaved draft';
  s.confirm(true);
  await s.close('button');
  assert.equal(s.$('#settings').open, true);
  s.confirm(false);
  await s.close('button');
  await s.close('escape');
  assert.equal(s.prompts.length, 1, 'discard must not be prompted again during closing');
  s.runTimers();
  assert.equal(s.$('#settings').open, false);
  await s.open();
  assert.equal(s.$('#instructions').value, 'Saved custom instructions');
});

for (const method of ['button', 'escape']) {
  test(`${method}: cancelling discard retains the open dialog and draft`, async () => {
    const s = setup();
    await s.open();
    s.$('#instructions').value = 'Unsaved draft';
    await s.close(method);
    assert.ok(s.prompts.length, 'expected a discard confirmation');
    assert.equal(s.$('#settings').open, true);
    assert.equal(s.$('#instructions').value, 'Unsaved draft');
    s.confirm(true);
    await s.close(method);
    assert.equal(s.$('#settings').open, false);
    await s.open();
    assert.equal(s.$('#instructions').value, 'Saved custom instructions');
  });
}

test('saving then closing retains the saved instructions without confirmation', async () => {
  const s = setup();
  await s.open();
  s.$('#instructions').value = 'New instructions';
  await s.$('#instructions-form').onsubmit({ preventDefault() {} });
  await s.close('button');
  assert.equal(s.$('#settings').open, false);
  assert.equal(s.prompts.length, 0);
  await s.open();
  assert.equal(s.$('#instructions').value, 'New instructions');
});

test('cancelling reset retains saved instructions and the draft', async () => {
  const s = setup();
  await s.open();
  s.$('#instructions').value = 'Unsaved draft';
  await s.$('#instructions-reset').onclick();
  assert.ok(s.prompts.length, 'expected a reset confirmation');
  assert.equal(s.stored(), 'Saved custom instructions');
  assert.equal(s.$('#instructions').value, 'Unsaved draft');
  s.confirm(true);
  await s.$('#instructions-reset').onclick();
  assert.equal(s.stored(), 'Default instructions');
  assert.equal(s.$('#instructions').value, 'Default instructions');
});
