import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../app/web/src/main.js', import.meta.url), 'utf8');
const start = source.indexOf("  $('#goto-source').onclick = gotoSourceFromView;");
const end = source.indexOf('  // Tools', start);
assert.ok(start >= 0 && end > start);
const wiring = source.slice(start, end);

function setup() {
  let viewport = 1200;
  let hidden = true;
  let collapsed = false;
  let fixed;
  let resize = () => {};
  const writes = [];
  const mobile = () => viewport <= 760;
  const sideWidth = () => hidden ? 0 : mobile() ? viewport : collapsed ? 44 : 260;
  const splitWidth = () => hidden || mobile() ? 0 : 6;
  const rightWidth = () => hidden ? 0 : mobile() ? viewport
    : Math.max(280, fixed ?? (viewport - sideWidth() - splitWidth()) / 2);
  const nodes = {
    '#goto-source': {},
    '#app': { getBoundingClientRect: () => ({ width: hidden ? 0 : viewport, left: 0, right: viewport }),
      style: { setProperty(name, value) {
        assert.equal(name, '--right-width'); fixed = parseFloat(value); writes.push({ viewport, fixed });
      } } },
    '#left': { getBoundingClientRect: () => ({ width: sideWidth() }) },
    '#right': { getBoundingClientRect: () => ({ width: rightWidth() }) },
    '#split': { getBoundingClientRect: () => ({ width: splitWidth() }), setAttribute() {}, setPointerCapture() {} },
  };
  class ResizeObserver { constructor(callback) { resize = callback; } observe() {} }
  vm.runInNewContext(wiring, { $: (selector) => nodes[selector], ResizeObserver,
    gotoSourceFromView() {}, window: { innerWidth: viewport } });
  return {
    writes, width: rightWidth,
    show() { hidden = false; resize(); },
    collapse(value) { collapsed = value; resize(); },
    viewport(value) { viewport = value; resize(); },
    key(key) { nodes['#split'].onkeydown({ key, preventDefault() {} }); },
    initial() { resize(); },
  };
}

test('stacked layout preserves the untouched responsive desktop width', () => {
  const ui = setup();
  ui.initial();
  ui.show();
  assert.equal(ui.width(), 467);
  ui.collapse(true);
  assert.equal(ui.width(), 575);
  ui.collapse(false);
  assert.equal(ui.width(), 467);
  ui.viewport(700);
  assert.equal(ui.width(), 700);
  ui.viewport(1200);
  assert.equal(ui.width(), 467);
  assert.equal(ui.writes.length, 0, 'stacked layout must not install a fixed width');
});

test('stacked layout preserves a width previously chosen by the user', () => {
  const ui = setup();
  ui.show();
  ui.key('ArrowLeft');
  const chosen = ui.width();
  const writesBefore = ui.writes.length;
  assert.ok(chosen > 467);
  ui.viewport(700);
  assert.equal(ui.width(), 700);
  ui.viewport(1200);
  assert.equal(ui.width(), chosen);
  assert.equal(ui.writes.length, writesBefore, 'stacked layout must not replace the chosen width');
});
