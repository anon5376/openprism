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
const chats = part('function newChat()', '\n// The model and effort menus');
const assistant = part('function renderProposal(', '\n// Settings');
const stopHandler = part("  $('#stop').onclick =", "  $('#new-chat').onclick =", source.indexOf('function wire()'));

function setup({ delaySave = false } = {}) {
  function node(props = {}, children = []) {
    return { children, hidden: false, textContent: children.filter((item) => typeof item === 'string').join(''), ...props,
      append(child) { child.remove?.(); this.children.push(child); if (typeof child === 'object') child.parent = this; },
      replaceChildren(...items) { this.children = items; },
      remove() { if (this.parent) this.parent.children = this.parent.children.filter((item) => item !== this); this.parent = null; },
    };
  }
  const nodes = new Map();
  const $ = (selector) => { if (!nodes.has(selector)) nodes.set(selector, node()); return nodes.get(selector); };
  const S = { chats: [], chat: null, providers: [{ id: 'synthetic', name: 'Synthetic', has_key: true, consented: true }],
    selection: { provider: 'synthetic', model: 'synthetic-model' }, project: { root: '/synthetic-first' },
    active: null, tabs: new Map(), files: [], sending: false, request: null };
  const calls = [], refreshes = [];
  let streamEvent, finish, fail, streamBody, releaseSave;
  let markReady;
  const ready = new Promise((resolve) => { markReady = resolve; });
  const context = vm.createContext({
    $, S, el: (_tag, props, ...children) => node(props, children),
    saveAll: () => delaySave ? new Promise((resolve) => { releaseSave = resolve; }) : Promise.resolve(),
    api: async (route, body) => { calls.push({ route, body }); return { status: 'kept', rel: 'synthetic.tex' }; },
    refreshTree: async () => { refreshes.push(S.project.root); }, openFile: async () => {}, closeTab: async () => {}, reloadTab: async () => {},
    view: { state: { selection: { main: { empty: true } } } }, effortInUse: () => 'default',
    setInterval: () => 1, clearInterval() {},
    stream: async (_route, body, onEvent) => {
      streamBody = body; streamEvent = onEvent; markReady();
      await new Promise((resolve, reject) => { finish = resolve; fail = reject; });
    },
  });
  vm.runInContext(`${chats}\n${assistant}\n${stopHandler}`, context);
  return { $, S, context, calls, refreshes, ready,
    event: (event) => streamEvent(event), finish: () => finish(), fail: () => fail(new Error('Synthetic disconnect')), body: () => streamBody,
    releaseSave: () => releaseSave(),
    send() { $('#prompt').value = 'Synthetic question'; return context.send({ preventDefault() {} }); },
  };
}

const messages = (chat) => chat.box.children.filter((child) => child.class?.startsWith('msg '));
const proposal = (chat) => chat.box.children.find((child) => child.class === 'proposal');

test('an existing reply node continues receiving text after switching chats', async () => {
  const ui = setup();
  const original = ui.context.newChat();
  const sending = ui.send();
  await ui.ready;
  ui.event({ type: 'start', request: 'request-one', conversation: 'conversation-one' });
  ui.event({ type: 'text', text: 'First ' });
  const other = ui.context.newChat();
  ui.event({ type: 'text', text: 'second' });
  ui.finish();
  await sending;
  assert.ok(messages(original).some((n) => n.textContent === 'First second'));
  assert.equal(messages(other).length, 0);
  assert.equal(original.id, 'conversation-one');
});

test('delayed text stays in the originating chat after switching chats', async () => {
  const ui = setup();
  const original = ui.context.newChat();
  const sending = ui.send();
  await ui.ready;
  const other = ui.context.newChat();
  ui.$('#chat-panel').hidden = true;
  ui.event({ type: 'start', request: 'request-one', conversation: 'conversation-one' });
  ui.event({ type: 'text', text: 'Delayed reply' });
  ui.finish();
  await sending;
  assert.ok(messages(original).some((n) => n.textContent === 'Delayed reply'));
  assert.equal(messages(other).length, 0);
  assert.equal(ui.$('#chat-panel').hidden, true);
  assert.equal(original.id, 'conversation-one');
});

test('a delayed proposal appears in the originating chat after switching chats', async () => {
  const ui = setup();
  const original = ui.context.newChat();
  const sending = ui.send();
  await ui.ready;
  const other = ui.context.newChat();
  ui.event({ type: 'edit_proposal', id: 'proposal-one', rel: 'synthetic.tex', summary: 'synthetic', diff: '+text' });
  ui.finish();
  await sending;
  assert.ok(proposal(original), 'proposal belongs to the chat that sent the request');
  assert.equal(proposal(other), undefined);
});

test('proposal Keep targets its originating project after a project switch', async () => {
  const ui = setup();
  const original = ui.context.newChat();
  const sending = ui.send();
  await ui.ready;
  ui.event({ type: 'edit_proposal', id: 'proposal-one', rel: 'synthetic.tex', summary: 'synthetic', diff: '+text' });
  const keep = proposal(original).children[0].children[1].children[1];
  ui.S.project = { root: '/synthetic-second' };
  ui.context.newChat();
  await keep.onclick();
  ui.finish();
  await sending;
  const apply = ui.calls.find((call) => call.route === 'edit/apply');
  assert.equal(apply.body.project, '/synthetic-first');
  assert.deepEqual(ui.refreshes, [], 'a different active project must not be refreshed');
});

test('request project is captured before asynchronous save finishes', async () => {
  const ui = setup({ delaySave: true });
  const original = ui.context.newChat();
  original.id = 'conversation-original';
  const sending = ui.send();
  ui.S.project = { root: '/synthetic-second' };
  ui.context.newChat();
  ui.releaseSave();
  await ui.ready;
  const body = ui.body();
  ui.finish();
  await sending;
  assert.equal(body.project, '/synthetic-first');
  assert.equal(body.conversation, 'conversation-original');
});

test('Stop before request start is sent when its ID arrives', async () => {
  const ui = setup();
  ui.context.newChat();
  const sending = ui.send();
  await ui.ready;
  assert.equal(ui.$('#stop').hidden, false);
  ui.$('#stop').onclick();
  ui.$('#stop').onclick();
  assert.equal(ui.calls.filter((call) => call.route === 'assistant/stop').length, 0);
  ui.event({ type: 'start', request: 'request-one', conversation: 'conversation-one' });
  await Promise.resolve();
  ui.finish();
  await sending;
  assert.deepEqual(ui.calls.filter((call) => call.route === 'assistant/stop').map((call) => call.body.request), ['request-one']);
});

test('stream failure releases the send state and reports to the originating chat', async () => {
  const ui = setup();
  const original = ui.context.newChat();
  const sending = ui.send();
  await ui.ready;
  const other = ui.context.newChat();
  ui.fail();
  await sending;
  assert.ok(messages(original).some((n) => n.textContent === 'Synthetic disconnect'));
  assert.equal(messages(other).length, 0);
  assert.equal(ui.S.sending, false);
  assert.equal(ui.S.request, null);
  assert.equal(ui.$('#send').hidden, false);
  assert.equal(ui.$('#stop').hidden, true);
});

test('a pending tree refresh cannot overwrite a subsequently selected project', async () => {
  let resolve;
  const first = { root: '/synthetic-first' }, second = { root: '/synthetic-second', tree: ['second'] };
  const S = { project: first };
  let rendered = 0;
  const context = vm.createContext({ S, api: () => new Promise((r) => { resolve = r; }),
    renderTree() { rendered++; }, renderMainPicker() { rendered++; } });
  vm.runInContext(part('async function refreshTree()', '\n// Compile'), context);
  const refreshing = context.refreshTree();
  S.project = second;
  resolve({ tree: ['first'], main: 'first.tex' });
  await refreshing;
  assert.deepEqual(second.tree, ['second']);
  assert.equal(rendered, 0);
});

test('Stop after request start targets that request', async () => {
  const ui = setup();
  ui.context.newChat();
  const sending = ui.send();
  await ui.ready;
  ui.event({ type: 'start', request: 'request-one', conversation: 'conversation-one' });
  ui.$('#stop').onclick();
  await Promise.resolve();
  ui.finish();
  await sending;
  assert.deepEqual(ui.calls.filter((call) => call.route === 'assistant/stop').map((call) => call.body.request), ['request-one']);
});

test('a rejected Stop can be manually retried while duplicate clicks stay suppressed', async () => {
  const ui = setup();
  ui.context.newChat();
  let rejectStop;
  const stops = [];
  ui.context.api = (route, body) => {
    assert.equal(route, 'assistant/stop');
    stops.push(body.request);
    return stops.length === 1 ? new Promise((_resolve, reject) => { rejectStop = reject; }) : Promise.resolve({ stopped: true });
  };
  const sending = ui.send();
  await ui.ready;
  ui.event({ type: 'start', request: 'request-one', conversation: 'conversation-one' });
  ui.$('#stop').onclick();
  ui.$('#stop').onclick();
  assert.deepEqual(stops, ['request-one']);
  rejectStop(new Error('Synthetic stop failure'));
  await new Promise(setImmediate);
  ui.$('#stop').onclick();
  ui.$('#stop').onclick();
  await new Promise(setImmediate);
  ui.$('#stop').onclick();
  ui.finish();
  await sending;
  assert.deepEqual(stops, ['request-one', 'request-one']);
});

test('a stale Stop rejection cannot change or report against a later request', async () => {
  const ui = setup();
  const original = ui.context.newChat();
  let rejectOld;
  const stops = [];
  ui.context.api = (_route, body) => {
    stops.push(body.request);
    return body.request === 'old' ? new Promise((_resolve, reject) => { rejectOld = reject; }) : Promise.resolve({ stopped: true });
  };
  const first = ui.send();
  await ui.ready;
  ui.event({ type: 'start', request: 'old', conversation: 'one' });
  ui.$('#stop').onclick();
  ui.finish();
  await first;
  const second = ui.send();
  await new Promise(setImmediate);
  ui.event({ type: 'start', request: 'new', conversation: 'one' });
  rejectOld(new Error('Synthetic old stop failure'));
  await new Promise(setImmediate);
  ui.$('#stop').onclick();
  await new Promise(setImmediate);
  ui.finish();
  await second;
  assert.deepEqual(stops, ['old', 'new']);
  assert.ok(!messages(original).some((n) => n.textContent.includes('Synthetic old stop failure')));
});
