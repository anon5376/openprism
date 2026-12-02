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

function setup() {
  const nodes = new Map();
  const $ = (selector) => {
    if (!nodes.has(selector)) nodes.set(selector, {
      value: '', textContent: '', hidden: false, open: false, disabled: false,
      style: { setProperty() {} }, classList: { add() {}, remove() {}, toggle() {} },
      showModal() { this.open = true; }, close() { this.open = false; },
    });
    return nodes.get(selector);
  };
  const defaults = 'Default instructions';
  let stored = 'Original instructions';
  const requests = [];
  const prompts = [];
  let answer = true;
  const result = () => ({ text: stored, default: defaults, custom: stored !== defaults });
  const api = async (route, body) => {
    if (route === 'instructions/get') return result();
    assert.equal(route, 'instructions/save');
    return new Promise((resolve, reject) => requests.push({
      text: body.text,
      succeed() { stored = body.text.trim() || defaults; resolve(result()); },
      fail() { reject(new Error('save failed')); },
    }));
  };
  const context = vm.createContext({
    $, api, S: { appearance: { motion: 'none' } },
    document: { querySelector: () => ({ classList: { toggle() {} }, scrollTop: 0 }), querySelectorAll: () => [] },
    window: { confirm: (message) => { prompts.push(message); return answer; } },
    closePickers() {}, closeMenus() {}, loadState: async () => {}, fillProviderForm() {}, renderAppearance() {},
    saveProvider() {}, showFound() {}, keyHint() {}, loadFormModels() {},
    setTimeout() {}, clearTimeout() {},
  });
  vm.runInContext(`${settingsCode}\n${instructionsCode}\n${handlers}`, context);
  return { $, requests, prompts, confirm: (value) => { answer = value; },
    stored: () => stored, open: () => $('#open-settings').onclick() };
}

for (const operation of ['save', 'reset']) {
  for (const outcome of ['success', 'failure']) {
    test(`${operation} blocks overlapping writes and releases controls after ${outcome}`, async () => {
      const ui = setup();
      await ui.open();
      const save = () => ui.$('#instructions-form').onsubmit({ preventDefault() {} });
      const reset = () => ui.$('#instructions-reset').onclick();
      const saveButton = ui.$('#instructions-form button[type="submit"]');
      const resetButton = ui.$('#instructions-reset');
      ui.$('#instructions').value = 'Earlier value';
      const pending = operation === 'save' ? save() : reset();
      assert.equal(ui.requests.length, 1);
      ui.$('#instructions').value = 'Newer draft';
      const overlappingSave = save();
      const overlappingReset = reset();
      assert.equal(ui.requests.length, 1, 'no second write may start while a write is pending');
      assert.equal(saveButton.disabled, true);
      assert.equal(resetButton.disabled, true);
      assert.equal(ui.$('#instructions').disabled, false);
      await Promise.all([overlappingSave, overlappingReset]);

      if (outcome === 'success') ui.requests[0].succeed();
      else ui.requests[0].fail();
      await pending.catch(() => {});
      assert.equal(saveButton.disabled, false);
      assert.equal(resetButton.disabled, false);
      assert.equal(ui.$('#instructions').value, 'Newer draft');
      assert.equal(ui.stored(), outcome === 'failure' ? 'Original instructions'
        : operation === 'save' ? 'Earlier value' : 'Default instructions');
      ui.confirm(false);
      const before = ui.prompts.length;
      ui.$('#settings-close').onclick();
      assert.equal(ui.prompts.length, before + 1);
      assert.equal(ui.$('#settings').open, true);
      assert.equal(ui.$('#instructions').value, 'Newer draft');

      const retry = save();
      assert.equal(ui.requests.length, 2, 'a later save must be allowed');
      ui.requests[1].succeed();
      await retry;
      assert.equal(ui.stored(), 'Newer draft');
      ui.$('#settings-close').onclick();
      assert.equal(ui.prompts.length, before + 1, 'saved text must close without a discard prompt');
      assert.equal(ui.$('#settings').open, false);
    });
  }
}

for (const operation of ['save', 'reset']) {
  test(`typing during ${operation} survives its completion`, async () => {
    const ui = setup();
    await ui.open();
    ui.$('#instructions').value = 'Submitted instructions';
    const pending = operation === 'save'
      ? ui.$('#instructions-form').onsubmit({ preventDefault() {} })
      : ui.$('#instructions-reset').onclick();
    assert.equal(ui.requests.length, 1);
    assert.equal(ui.requests[0].text, operation === 'save' ? 'Submitted instructions' : '');
    ui.$('#instructions').value = 'Newer draft';
    ui.$('#instructions').oninput?.();
    ui.requests[0].succeed();
    await pending;
    assert.equal(ui.stored(), operation === 'save' ? 'Submitted instructions' : 'Default instructions');
    assert.equal(ui.$('#instructions').value, 'Newer draft');
    assert.match(ui.$('#instructions-state').textContent, /unsaved/i);
    assert.match(ui.$('#instructions-saved').textContent, /newer edits are unsaved/i);
    ui.confirm(false);
    const promptsBeforeClose = ui.prompts.length;
    ui.$('#settings-close').onclick();
    assert.equal(ui.prompts.length, promptsBeforeClose + 1);
    assert.equal(ui.$('#settings').open, true);
    ui.$('#instructions').value = ui.stored();
    ui.$('#settings-close').onclick();
    assert.equal(ui.prompts.length, promptsBeforeClose + 1);
    assert.equal(ui.$('#settings').open, false);
  });
}
