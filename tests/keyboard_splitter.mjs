import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../app/web/src/main.js', import.meta.url), 'utf8');
const start = source.indexOf("  $('#goto-source').onclick = gotoSourceFromView;");
const end = source.indexOf('  // Tools', start);
assert.ok(start >= 0 && end > start, 'separator wiring must be present');
const wiring = source.slice(start, end);

function setup(initialAppWidth = 1200) {
  let width = 400;
  let appWidth = initialAppWidth;
  let writes = 0;
  let resize = () => {};
  const attributes = {};
  const split = {
    getBoundingClientRect: () => ({ width: 6 }),
    setAttribute(name, value) { attributes[name] = String(value); },
    getAttribute(name) { return attributes[name] ?? null; },
    setPointerCapture() {},
  };
  const nodes = {
    '#split': split,
    '#goto-source': {},
    '#app': {
      getBoundingClientRect: () => ({ width: appWidth, right: appWidth, left: 0 }),
      style: { setProperty(name, value) { if (name === '--right-width') { width = parseFloat(value); writes++; } } },
    },
    '#left': { getBoundingClientRect: () => ({ width: 260 }) },
    '#right': { getBoundingClientRect: () => ({ width }) },
  };
  const $ = (selector) => nodes[selector];
  const ResizeObserver = class { constructor(callback) { resize = callback; } observe() {} disconnect() {} };
  vm.runInNewContext(wiring, { $, window: { innerWidth: 1200 }, gotoSourceFromView() {}, ResizeObserver });
  split.onfocus?.({ target: split });
  return {
    split, width: () => width, writes: () => writes,
    resize(value) { appWidth = value; resize(); },
    key(key) {
      let prevented = false;
      split.onkeydown?.({ key, target: split, preventDefault() { prevented = true; } });
      return prevented;
    },
  };
}

test('hidden startup does not set a fixed width; visible resize updates accessible values', () => {
  const ui = setup(0);
  ui.resize(0);
  assert.equal(ui.writes(), 0);
  ui.resize(1200);
  assert.equal(ui.writes(), 0, 'valid default width should remain responsive');
  assert.equal(Number(ui.split.getAttribute('aria-valuenow')), 400);
  assert.equal(Number(ui.split.getAttribute('aria-valuemax')), 654);
  ui.resize(900);
  assert.equal(ui.width(), 354, 'width is clamped only when the available space requires it');
  assert.equal(Number(ui.split.getAttribute('aria-valuenow')), 354);
});

test('arrow keys resize the PDF pane and update its accessible value', () => {
  const ui = setup();
  assert.equal(ui.key('ArrowLeft'), true, 'ArrowLeft should be handled');
  assert.ok(ui.width() > 400, 'ArrowLeft should widen the PDF pane');
  assert.equal(Number(ui.split.getAttribute('aria-valuenow')), ui.width());
  const wider = ui.width();
  assert.equal(ui.key('ArrowRight'), true, 'ArrowRight should be handled');
  assert.ok(ui.width() < wider, 'ArrowRight should narrow the PDF pane');
  assert.equal(Number(ui.split.getAttribute('aria-valuenow')), ui.width());
  assert.equal(ui.key('Tab'), false);
});

test('Home and End reach bounds without pushing either pane below its minimum', () => {
  const ui = setup();
  assert.equal(ui.key('Home'), true, 'Home should be handled');
  assert.equal(ui.width(), 280);
  assert.equal(Number(ui.split.getAttribute('aria-valuemin')), ui.width());
  ui.key('ArrowRight');
  assert.equal(ui.width(), 280);
  assert.equal(ui.key('End'), true, 'End should be handled');
  assert.equal(ui.width(), 654);
  assert.equal(Number(ui.split.getAttribute('aria-valuemax')), ui.width());
  ui.key('ArrowLeft');
  assert.equal(ui.width(), 654);
  assert.equal(Number(ui.split.getAttribute('aria-valuenow')), ui.width());
});

test('pointer dragging still resizes the PDF pane', () => {
  const ui = setup();
  ui.split.onpointerdown({ pointerId: 1, target: ui.split });
  ui.split.onpointermove({ clientX: 900, target: ui.split });
  assert.equal(ui.width(), 297);
  ui.split.onpointerup();
  ui.split.onpointermove({ clientX: 800, target: ui.split });
  assert.equal(ui.width(), 297);
});
