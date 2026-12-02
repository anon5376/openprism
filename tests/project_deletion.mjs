import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../app/web/src/main.js', import.meta.url), 'utf8');
const code = source.slice(source.indexOf('// Project list and switching'), source.indexOf('function showStart()'));
function setup(answer = true, fail = false) {
  const selected = { name: 'Delete me', path: '/synthetic-projects/Delete me', modified: 0 };
  const kept = { name: 'Keep me', path: '/synthetic-projects/Keep me', modified: 0 };
  const S = { projects: [selected, kept], trashDir: '/synthetic-home/Trash' };
  const calls = [], questions = [], notices = [], nodes = new Map();
  const node = (tag = '', props = {}, ...children) => ({ tag, ...props, children, value: '', hidden: true,
    replaceChildren(...children) { this.children = children; } });
  const $ = key => { if (!nodes.has(key)) nodes.set(key, node()); return nodes.get(key); };
  const context = { S, $, el: node, window: { confirm(message) { questions.push(message); return answer; } },
    api: async (route, body) => { calls.push({ route, body }); if (fail) throw new Error('Move failed; original retained'); return { trash_path: '/synthetic-home/Trash/unique/Delete me' }; },
    loadState: async () => {}, startError(error) { notices.push(error.message); }, openProject() {} };
  vm.runInNewContext(code, context);
  context.renderProjects();
  const row = $('#project-rows').children[0];
  const remove = row.children.find(n => n.tag === 'button' && n.children.includes('Delete'));
  assert.ok(remove, 'each project row must offer Delete');
  return { S, selected, kept, calls, questions, notices, $, row, run: () => remove.onclick() };
}
test('Cancel names the project and OpenPrism Trash and sends no deletion', async () => {
  const ui = setup(false);
  await ui.run();
  assert.ok(ui.questions[0].replaceAll(ui.selected.path, '').includes(ui.selected.name), 'confirmation must name the project separately from its path');
  assert.ok(ui.questions[0].includes(ui.selected.path));
  assert.ok(ui.questions[0].includes('OpenPrism Trash'));
  assert.ok(ui.questions[0].includes(ui.S.trashDir));
  assert.equal(ui.calls.length, 0);
  assert.equal(ui.S.projects.length, 2);
  assert.equal(ui.$('#project-rows').children[0], ui.row);
});
test('Confirm targets only the selected folder and shows its recovery location', async () => {
  const ui = setup();
  await ui.run();
  assert.equal(ui.calls.length, 1);
  assert.equal(ui.calls[0].route, 'project/delete');
  assert.equal(ui.calls[0].body.path, ui.selected.path);
  assert.equal(ui.S.projects.length, 1);
  assert.equal(ui.S.projects[0], ui.kept);
  const displayedPaths = ui.$('#project-rows').children.flatMap(row => row.children
    .filter(node => node.tag === 'button' && node.title).map(node => node.title));
  assert.deepEqual(displayedPaths, [ui.kept.path]);
  assert.equal(ui.$('#start-notice').hidden, false);
  assert.ok(ui.$('#start-notice').textContent.includes('/synthetic-home/Trash/unique/Delete me'));
});
test('ordinary move failure leaves the displayed projects and shows the error', async () => {
  const ui = setup(true, true);
  await ui.run();
  assert.equal(ui.S.projects.length, 2);
  assert.equal(ui.$('#project-rows').children[0], ui.row);
  assert.equal(ui.notices[0], 'Move failed; original retained');
});
