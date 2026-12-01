import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../app/web/src/main.js', import.meta.url), 'utf8');
function part(start, end, from = 0) {
  const a = source.indexOf(start, from), b = source.indexOf(end, a + start.length);
  assert.ok(a >= 0 && b > a, `Missing production section: ${start}`);
  return source.slice(a, b);
}
const editor = part('function activeDoc(', '\nfunction gotoLine(');
const compile = part('async function compile()', '\nfunction renderLog(');
const history = part('async function renderHistory()', '\n// Assistant');
const chat = part('function renderProposal(', '\n// Settings');
const back = part('async function backToProjects()', '\nfunction setSideTab(');
const rename = part("  $('#rename-project').onclick =", '\n  // Compile and PDF', source.indexOf('function wire()'));
const historyForm = part("  $('#history-form').onsubmit =", '\n  // Assistant', source.indexOf('function wire()'));

function setup(mode = 'fail') {
  let text = 'Local draft', pendingWrite, pendingRename;
  const tab = { state: { doc: { toString: () => text } }, hash: 'old-hash', dirty: true, chain: Promise.resolve() };
  const project = { root: '/synthetic-project', name: 'Synthetic project' };
  const chatBox = { children: [], append(child) { this.children.push(child); child.parent = this; } };
  const S = { tabs: new Map([['main.tex', tab]]), active: 'other.tex', project, files: ['main.tex'],
    chat: { title: 'Synthetic chat', id: 'chat', box: chatBox }, chats: [],
    providers: [{ id: 'p', name: 'Synthetic provider', has_key: true, consented: true }],
    selection: { provider: 'p', model: 'synthetic-model' }, sending: false, realtime: false };
  const nodes = new Map(), calls = [], streams = [], notices = [];
  function node(props = {}, children = []) {
    return { value: '', hidden: false, textContent: '', children, ...props,
      style: { setProperty() {} }, classList: { add() {}, remove() {}, toggle() {} },
      append(child) { this.children.push(child); child.parent = this; },
      replaceChildren(...items) { this.children = items; },
      remove() { if (this.parent) this.parent.children = this.parent.children.filter((n) => n !== this); },
      setAttribute() {}, removeAttribute() {},
    };
  }
  const $ = (selector) => { if (!nodes.has(selector)) nodes.set(selector, node()); return nodes.get(selector); };
  $('#main-file').value = 'main.tex';
  $('#prompt').value = 'Synthetic question';
  const api = async (route, body) => {
    calls.push({ route, body });
    if (route === 'file/write') {
      if (mode === 'deferred') return await new Promise((resolve, reject) => { pendingWrite = { resolve, reject }; });
      if (mode === 'fail' || mode === 'deferredProject') throw new Error('Synthetic write failure');
      if (mode === 'stale') { const error = new Error('Synthetic stale write'); error.code = 'stale'; throw error; }
      return { hash: 'saved-hash' };
    }
    if (route === 'history/list') return { commits: [{ id: 'commit', message: 'Synthetic version', time: 0 }] };
    if (route === 'history/commit') return { commit: 'commit' };
    if (route === 'edit/apply') return { rel: 'main.tex', status: 'kept', hash: 'saved-hash' };
    if (route === 'file/read') return { text: 'Disk content', hash: 'disk-hash' };
    if (route === 'project/rename') {
      if (mode === 'deferredRename') return await new Promise((resolve) => { pendingRename = resolve; });
      return { root: '/synthetic-renamed', name: 'Renamed' };
    }
    return {};
  };
  const context = vm.createContext({
    S, $, api, clearTimeout() {}, saveTimer: null,
    el: (_tag, props, ...children) => node(props, children),
    view: { state: { doc: { toString: () => text }, selection: { main: { empty: true } } }, setState() {} },
    EditorState: { create: () => ({}) }, editorState: (_rel, value) => ({ doc: { toString: () => value } }),
    renderTabs() {}, renderTree() {}, renderOutline() {}, renderMainPicker() {}, syncEditorTheme() {}, applyDiagnostics() {},
    closeMenus() {}, setStatus() {}, renderInfo() {}, loadPdf: async () => {},
    stream: async (route) => { streams.push(route); },
    refreshTree: async () => {}, loadState: async () => {}, showStart() {},
    askText: async () => 'Renamed', openProject: async (request) => request(), startError() {},
    setToolsOpen() {}, setTool() {}, newChat() {},
    addMessage() { return node(); }, scrollMessages() {}, renderChatList() {}, effortInUse: () => 'default',
    setInterval: () => 1, clearInterval() {}, setTimeout() {},
  });
  vm.runInContext(`${editor}\n${compile}\n${history}\n${chat}\n${back}\n${rename}\n${historyForm}`, context);
  return { context, S, tab, $, calls, streams, notices, project,
    edit(value) { text = value; tab.dirty = true; },
    pending: () => pendingWrite,
    finishRename: () => pendingRename({ root: '/synthetic-renamed', name: 'Renamed' }),
    setMode(value) { mode = value; },
  };
}

for (const mode of ['fail', 'stale']) {
  test(`${mode} write failure keeps the tab and its draft open`, async () => {
    const ui = setup(mode);
    await ui.context.closeTab('main.tex');
    assert.equal(ui.S.tabs.get('main.tex'), ui.tab);
    assert.equal(ui.tab.dirty, true);
    assert.equal(ui.tab.state.doc.toString(), 'Local draft');
  });
}

test('a conflicted draft can be downloaded with its latest edits', async () => {
  const ui = setup('stale');
  let blob, downloaded;
  ui.context.Blob = Blob;
  ui.context.URL = { createObjectURL(value) { blob = value; return 'blob:draft'; } };
  const el = ui.context.el;
  ui.context.el = (tag, props, ...children) => tag === 'a'
    ? { click() { downloaded = { name: props.download, url: props.href }; } }
    : el(tag, props, ...children);
  await assert.rejects(ui.context.saveTab('main.tex'), { code: 'stale' });
  const notice = ui.$('#notice');
  assert.match(notice.children[0].children[0], /Save conflict/);
  ui.edit('Recovered draft with newer edits');
  notice.children.find((item) => item.children.includes('Download draft')).onclick();
  assert.deepEqual(downloaded, { name: 'draft-main.tex', url: 'blob:draft' });
  assert.equal(await blob.text(), 'Recovered draft with newer edits');
  assert.equal(ui.tab.dirty, true);
  assert.equal(ui.calls.length, 1);
});

test('trying to leave the project keeps draft recovery actions available', async () => {
  const ui = setup('stale');
  await ui.context.backToProjects();
  assert.equal(ui.S.project, ui.project);
  assert.ok(ui.$('#notice').children.some((item) => item.children.includes('Download draft')));
});

test('successful save writes the draft and then closes its tab', async () => {
  const ui = setup('ok');
  await ui.context.closeTab('main.tex');
  assert.equal(ui.calls.find((call) => call.route === 'file/write').body.text, 'Local draft');
  assert.equal(ui.S.tabs.has('main.tex'), false);
});

test('typing while a close save is pending keeps the newer draft open', async () => {
  const ui = setup('deferred');
  const closing = ui.context.closeTab('main.tex');
  await new Promise(setImmediate);
  ui.edit('Newer draft');
  ui.pending().resolve({ hash: 'saved-hash' });
  await closing;
  assert.equal(ui.S.tabs.get('main.tex'), ui.tab);
  assert.equal(ui.tab.dirty, true);
  assert.equal(ui.tab.state.doc.toString(), 'Newer draft');
});

test('a close completing after a project switch cannot close the new project tab', async () => {
  const ui = setup('deferred');
  const closing = ui.context.closeTab('main.tex');
  await new Promise(setImmediate);
  const otherTab = { state: { doc: { toString: () => 'Other draft' } }, hash: 'other', dirty: true, chain: Promise.resolve() };
  ui.S.project = { root: '/synthetic-other', name: 'Other project' };
  ui.S.tabs = new Map([['main.tex', otherTab]]);
  ui.pending().resolve({ hash: 'saved-hash' });
  await closing;
  assert.equal(ui.S.tabs.get('main.tex'), otherTab);
  assert.equal(otherTab.state.doc.toString(), 'Other draft');
});

test('compile does not start when saving fails', async () => {
  const ui = setup();
  await ui.context.compile();
  assert.equal(ui.streams.includes('compile'), false);
  assert.equal(ui.S.compiling, false);
});

test('assistant send retains the prompt and does not start when saving fails', async () => {
  const ui = setup();
  await ui.context.send({ preventDefault() {} });
  assert.equal(ui.streams.includes('assistant/send'), false);
  assert.equal(ui.$('#prompt').value, 'Synthetic question');
});

test('Keep does not apply a proposal when saving fails', async () => {
  const ui = setup();
  ui.context.renderProposal({ id: 'proposal', rel: 'main.tex', summary: 'Synthetic', diff: '+change' }, ui.S.chat, ui.project.root);
  const proposal = ui.S.chat.box.children.find((item) => item.class === 'proposal');
  await proposal.children[0].children[1].children[1].onclick();
  assert.equal(ui.calls.some((call) => call.route === 'edit/apply'), false);
});

test('history commit does not proceed when saving fails', async () => {
  const commit = setup();
  await commit.$('#history-form').onsubmit({ preventDefault() {} });
  assert.equal(commit.calls.some((call) => call.route === 'history/commit'), false);
});

test('history restore does not proceed when saving fails', async () => {
  const restore = setup();
  await restore.context.renderHistory();
  await restore.$('#history-list').children[0].children[1].onclick();
  assert.equal(restore.calls.some((call) => call.route === 'history/restore'), false);
});

test('opening another project does not begin when saving the current draft fails', async () => {
  const ui = setup();
  vm.runInContext(part('async function openProject(', '\nasync function backToProjects('), ui.context);
  let requested = false;
  await ui.context.openProject(async () => { requested = true; throw new Error('Synthetic request stopped'); });
  assert.equal(requested, false);
  assert.equal(ui.S.project, ui.project);
  assert.equal(ui.S.tabs.get('main.tex'), ui.tab);
});

test('typing during a pending project switch preserves the current draft', async () => {
  const ui = setup('ok');
  ui.tab.dirty = false;
  vm.runInContext(part('async function openProject(', '\nasync function backToProjects('), ui.context);
  let finish;
  const switching = ui.context.openProject(() => new Promise((resolve) => { finish = resolve; }));
  await new Promise(setImmediate);
  ui.edit('Draft typed during project switch');
  finish({ root: '/synthetic-other', name: 'Other project' });
  await switching;
  assert.equal(ui.S.project, ui.project);
  assert.equal(ui.S.tabs.get('main.tex'), ui.tab);
  assert.equal(ui.tab.state.doc.toString(), 'Draft typed during project switch');
});

test('return to project list keeps the project and draft when saving fails', async () => {
  const ui = setup();
  await ui.context.backToProjects();
  assert.equal(ui.S.project, ui.project);
  assert.equal(ui.S.tabs.get('main.tex'), ui.tab);
  assert.equal(ui.tab.dirty, true);
});

test('rename does not move the project when saving fails', async () => {
  const ui = setup();
  await ui.$('#rename-project').onclick();
  assert.equal(ui.calls.some((call) => call.route === 'project/rename'), false);
  assert.equal(ui.S.project, ui.project);
  assert.equal(ui.S.tabs.get('main.tex'), ui.tab);
});

test('typing while rename is pending preserves the draft after the move', async () => {
  const ui = setup('deferredRename');
  vm.runInContext(part('async function openProject(', '\nasync function backToProjects('), ui.context);
  const renaming = ui.$('#rename-project').onclick();
  await new Promise(setImmediate);
  ui.edit('Draft typed during rename');
  ui.finishRename();
  await renaming;
  assert.equal(ui.S.tabs.get('main.tex'), ui.tab);
  assert.equal(ui.tab.state.doc.toString(), 'Draft typed during rename');
  assert.equal(ui.tab.dirty, true);
  assert.equal(ui.S.project, ui.project, 'rename retains the owning project object');
  assert.equal(ui.S.project.root, '/synthetic-renamed');
  assert.equal(ui.S.project.name, 'Renamed');
  assert.equal(ui.$('#project-name').textContent, 'Renamed');
  assert.equal(ui.$('#export').href, '/api/project/export?project=%2Fsynthetic-renamed');
});

test('reload cannot replace a dirty draft with disk content', async () => {
  const ui = setup();
  await ui.context.reloadTab('main.tex');
  assert.equal(ui.tab.state.doc.toString(), 'Local draft');
  assert.equal(ui.tab.dirty, true);
});

for (const phase of ['refresh', 'reload', 'close', 'close rejection']) {
  test(`history restore stops owning UI after switching projects during ${phase}`, async () => {
    const ui = setup('ok');
    ui.tab.dirty = false;
    if (phase === 'reload') ui.S.tabs.set('second.tex', {
      state: { doc: { toString: () => 'Origin second document' } }, dirty: false, chain: Promise.resolve(),
    });
    ui.S.files = phase === 'reload' ? ['main.tex', 'second.tex'] : [];
    const actions = [];
    let finish, reject;
    const pause = () => new Promise((resolve, fail) => { finish = resolve; reject = fail; });
    ui.context.refreshTree = () => phase === 'refresh' ? pause() : Promise.resolve();
    for (const [kind, name] of [['reload', 'reloadTab'], ['close', 'closeTab']]) {
      ui.context[name] = async (rel) => {
        actions.push([kind, ui.S.project.root, rel]);
        if (phase.startsWith(kind)) await pause();
      };
    }
    await ui.context.renderHistory();
    const restoring = ui.$('#history-list').children[0].children[1].onclick();
    await new Promise(setImmediate);
    assert.ok(finish, 'restore reached the selected pending operation');
    const other = { root: '/synthetic-second-project', name: 'Other project' };
    const otherTab = { dirty: true, state: { doc: { toString: () => 'Other project draft' } } };
    ui.S.project = other;
    ui.S.tabs = new Map([['main.tex', otherTab], ['second.tex', otherTab]]);
    ui.S.files = [];
    ui.$('#history-error').textContent = 'Current project state';
    ui.$('#history-error').hidden = true;
    if (phase === 'close rejection') reject(new Error('Old project action failed'));
    else finish();
    await restoring;
    assert.deepEqual(actions, phase === 'refresh' ? []
      : [[phase.startsWith('close') ? 'close' : 'reload', '/synthetic-project', 'main.tex']],
    'no tab action may target the newly selected project');
    assert.deepEqual(ui.calls.filter((call) => call.route === 'history/list').map((call) => call.body.project),
      ['/synthetic-project'], 'old restore must not refresh the new project history');
    assert.equal(ui.S.project, other);
    assert.equal(ui.S.tabs.get('main.tex'), otherTab);
    assert.equal(otherTab.state.doc.toString(), 'Other project draft');
    assert.equal(ui.$('#history-error').textContent, 'Current project state');
    assert.equal(ui.$('#history-error').hidden, true);
  });
}
