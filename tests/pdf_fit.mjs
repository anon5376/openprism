import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

// Exercise the actual PDF-loading and zoom handlers with controlled layout widths.
const source = readFileSync(new URL('../app/web/src/main.js', import.meta.url), 'utf8');
function block(start, end) {
  const a = source.indexOf(start), b = source.indexOf(end, a);
  assert.ok(a >= 0 && b > a, 'PDF handlers must be available');
  return source.slice(a, b);
}
const handlers = block('async function fitScale(', 'async function layoutPages(')
  + block('async function zoom(', '// Tools');

function setup(hidden = false) {
  const state = { scale: null, pdf: null, pdfTask: null };
  const pane = { get clientWidth() { return hidden ? 0 : 460; }, scrollTop: 0 };
  const nodes = { '#pdf': pane, '#tools-panel': { get clientWidth() { return hidden ? 460 : 0; } }, '#download-pdf': {} };
  const page = { getViewport: ({ scale }) => ({ width: 612 * scale }) };
  const doc = { getPage: async () => page };
  const context = { S: state, $: selector => nodes[selector], pdfUrl: () => '/synthetic.pdf',
    pdfjs: { getDocument: () => ({ promise: Promise.resolve(doc), destroy: async () => {} }) },
    layoutPages: async () => {}, closeMenus: () => {} };
  vm.runInNewContext(handlers, context);
  return { state, load: () => context.loadPdf(), zoom: factor => context.zoom(factor),
    show() { hidden = false; }, hide() { hidden = true; } };
}

test('first compile while Tools hides the preview fits the eventual visible pane', async () => {
  const ui = setup(true);
  await ui.load();
  ui.show();
  assert.ok(Math.abs(ui.state.scale * 612 - 420) < 1, `paper width was ${ui.state.scale * 612}, expected 420`);
});

test('visible initial compile fits and an explicit zoom survives a hidden recompile', async () => {
  const ui = setup();
  await ui.load();
  assert.ok(Math.abs(ui.state.scale * 612 - 420) < 1);
  const initial = ui.state.scale;
  await ui.zoom(1.2);
  const chosen = ui.state.scale;
  assert.ok(Math.abs(chosen - initial * 1.2) < 1e-9, `zoom was ${chosen}, expected ${initial * 1.2}`);
  ui.hide();
  await ui.load();
  ui.show();
  assert.equal(ui.state.scale, chosen);
});
