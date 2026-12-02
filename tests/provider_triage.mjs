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
const settings = part('// Settings\n', '\nasync function loadInstructions()');
const listing = part('function providerStateLine(', '\n// Appearance controls');
const save = part('async function saveProvider(', '\nfunction askText(');
const handlers = part('  // Settings\n', '  wireAppearance();', source.indexOf('function wire()'));
const modelMenu = part('function typedModelRow(', '\nfunction renderEffortMenu()');

function setup({ keySaveFailures = 0, deletionFailure = null, deferDeletion = false } = {}) {
  const nodes = new Map();
  function node(tag = '') {
    return { tag, value: '', hidden: false, textContent: '', children: [], dataset: {}, open: false,
      style: { setProperty() {} }, classList: { add() {}, remove() {}, toggle() {} },
      replaceChildren(...children) { this.children = children; }, append(...children) { this.children.push(...children); },
      showModal() { this.open = true; }, close() { this.open = false; }, focus() {},
      setAttribute(name, value) { this[name] = value; }, addEventListener(name, fn) { this[`on${name}`] = fn; },
    };
  }
  const $ = (selector) => { if (!nodes.has(selector)) nodes.set(selector, node()); return nodes.get(selector); };
  const providers = [
    { id: 'one', name: 'First', type: 'openai', base_url: 'https://one.invalid', has_key: true },
    { id: 'two', name: 'Second', type: 'openai', base_url: 'https://two.invalid', has_key: false },
  ];
  const S = { providers, models: {}, selection: null, appearance: { motion: 'none' } };
  const PRESETS = [{ id: 'other', name: 'Other', type: 'openai', url: '' }];
  const calls = [], prompts = [], pending = [];
  const storedKeys = new Map();
  let confirmed = false;
  let created = 0;
  let timer;
  const api = (route, body) => {
    calls.push({ route, body });
    if (deferDeletion && (route === 'provider/delete' || route === 'key/delete'))
      return new Promise((resolve, reject) => pending.push({ route, body, resolve, reject }));
    if (deletionFailure && (route === 'provider/delete' || route === 'key/delete'))
      return Promise.reject(new Error(deletionFailure));
    if (route === 'provider/models' || route === 'provider/save')
      return new Promise((resolve, reject) => pending.push({ route, body, resolve, reject }));
    if (route === 'key/set') {
      if (keySaveFailures-- > 0) return Promise.reject(new Error('Synthetic key storage failure'));
      storedKeys.set(body.provider, body.key);
      const row = S.providers.find((provider) => provider.id === body.provider);
      if (row) row.has_key = true;
      return Promise.resolve({ has_key: true });
    }
    return Promise.resolve({});
  };
  const context = vm.createContext({
    $, S, PRESETS, URL, api,
    document: { querySelector: () => ({ classList: { toggle() {} }, scrollTop: 0 }), querySelectorAll: () => [] },
    window: { confirm(message) { prompts.push(message); return confirmed; } },
    el(tag, props, ...children) { return Object.assign(node(tag), props, { children }); },
    closePickers() {}, closeMenus() {}, loadState: async () => {}, loadInstructions: async () => {},
    renderAppearance() {}, loadProviderModels: async () => {}, renderProviders() {}, saveSettingsSoon() {},
    setTimeout(fn) { timer = fn; return 1; }, clearTimeout() { timer = null; },
    selectModel() {}, icon() {}, modelRow: (_provider, model) => ({ children: [model.name] }),
  });
  vm.runInContext(`${settings}\n${listing}\n${save}\n${handlers}\n${modelMenu}`, context);
  return { $, S, context, calls, prompts, pending, timer: () => timer?.(),
    confirm(value) { confirmed = value; },
    storedKey: (id) => storedKeys.get(id),
    completeMetadata(request) {
      const index = S.providers.findIndex((provider) => provider.id === request.body.id);
      const saved = { ...request.body, id: index < 0 ? `created-${++created}` : request.body.id,
        has_key: index < 0 ? false : S.providers[index].has_key };
      if (index < 0) S.providers.push(saved);
      else S.providers[index] = saved;
      request.resolve(saved);
      return saved;
    },
    async open() { await context.openSettings(); },
    render() { context.renderProviderList(); },
    click(label) {
      const find = (n) => n && typeof n === 'object' && ((n.tag === 'button' && n.children.includes(label)) ? n : n.children?.map(find).find(Boolean));
      const button = $('#provider-list').children.map(find).find(Boolean);
      assert.ok(button, `${label} action exists`);
      return button.onclick();
    },
  };
}

for (const action of ['Delete', 'Remove key']) {
  test(`${action} failure is visible without discarding the current form or key`, async () => {
    const key = 'synthetic-delete-draft-placeholder';
    const ui = setup({ deletionFailure: `Synthetic deletion failure ${key}` });
    await ui.open();
    ui.context.fillProviderForm(ui.S.providers[1]);
    ui.$('#p-name').value = 'Unrelated provider draft';
    ui.$('#p-key').value = key;
    ui.confirm(true);
    ui.render();
    await ui.click(action).catch(() => {});
    assert.equal(ui.$('#p-error').hidden, false, 'the actual action handler must show a visible failure');
    assert.ok(ui.$('#p-error').textContent.length > 0);
    assert.ok(!ui.$('#p-error').textContent.includes(key), 'the visible message must not echo a pasted key');
    assert.equal(ui.$('#p-name').value, 'Unrelated provider draft');
    assert.equal(ui.$('#p-key').value, key);
    assert.equal(ui.S.editingProvider?.id, 'two');
    assert.equal(ui.$('#settings').open, true);
    assert.equal(ui.S.providers.length, 2);
  });
}

test('pending deletion blocks provider saves and duplicate deletion requests', async () => {
  const ui = setup({ deferDeletion: true });
  await ui.open();
  ui.context.fillProviderForm(ui.S.providers[0]);
  ui.confirm(true);
  ui.render();
  const deletion = ui.click('Delete');
  const save = ui.$('#provider-form').onsubmit({ preventDefault() {} });
  const duplicate = ui.click('Delete');
  assert.deepEqual(ui.calls.map((request) => request.route), ['provider/delete']);
  await Promise.all([save, duplicate]);
  ui.pending.find((request) => request.route === 'provider/delete').resolve({});
  await deletion;
  assert.equal(ui.$('#p-save').disabled, false);
});

for (const outcome of ['success', 'failure']) {
  test(`late save ${outcome} after close/reopen does not replace the new form or key`, async () => {
    const ui = setup();
    await ui.open();
    ui.$('#p-name').value = 'Earlier provider';
    ui.$('#p-key').value = 'synthetic-earlier-placeholder';
    const saving = ui.$('#provider-form').onsubmit({ preventDefault() {} });
    const request = ui.pending.find((item) => item.route === 'provider/save');
    ui.confirm(true);
    ui.$('#settings-close').onclick();
    await ui.open();
    ui.$('#p-name').value = 'Reopened provider draft';
    ui.$('#p-key').value = 'synthetic-reopened-placeholder';
    if (outcome === 'success') ui.completeMetadata(request);
    else request.reject(new Error('Synthetic late failure synthetic-earlier-placeholder synthetic-reopened-placeholder'));
    await saving;
    assert.equal(ui.$('#p-name').value, 'Reopened provider draft');
    assert.equal(ui.$('#p-key').value, 'synthetic-reopened-placeholder');
    assert.equal(ui.S.editingProvider, null);
    assert.equal(ui.$('#p-error').hidden, true, 'an old request must not put its error in a new form');
    assert.equal(ui.$('#settings').open, true);
  });
}

test('failed save messages redact submitted and current pasted keys', async () => {
  const ui = setup();
  await ui.open();
  const submitted = 'synthetic-submitted-error-placeholder';
  const current = 'synthetic-current-error-placeholder';
  ui.$('#p-key').value = submitted;
  const saving = ui.$('#provider-form').onsubmit({ preventDefault() {} });
  ui.$('#p-key').value = current;
  ui.$('#p-key').oninput?.();
  ui.pending.find((request) => request.route === 'provider/save').reject(new Error(`Could not save ${submitted} ${current}`));
  await saving;
  assert.equal(ui.$('#p-error').hidden, false);
  assert.ok(ui.$('#p-error').textContent.length > 0);
  assert.ok(!ui.$('#p-error').textContent.includes(submitted));
  assert.ok(!ui.$('#p-error').textContent.includes(current));
  assert.equal(ui.$('#p-key').value, current);
});

for (const [action, route, hasKey] of [
  ['Delete', 'provider/delete', true], ['Remove key', 'key/delete', true], ['Delete', 'provider/delete', false],
]) {
  for (const accepted of [false, true]) {
    test(`${action}: ${accepted ? 'confirm' : 'cancel'} ${hasKey ? 'with' : 'without'} a saved key`, async () => {
      const ui = setup();
      const provider = ui.S.providers[hasKey ? 0 : 1];
      ui.S.providers = [provider];
      ui.confirm(accepted);
      ui.render();
      await ui.click(action);
      assert.equal(ui.prompts.length, 1, 'the destructive action should request confirmation once');
      assert.ok(ui.prompts[0].includes(provider.name), 'the prompt should identify the affected provider');
      if (hasKey) assert.match(ui.prompts[0], /key/i);
      const requests = ui.calls.filter((call) => call.route === route);
      assert.equal(requests.length, accepted ? 1 : 0);
      if (accepted) assert.equal(requests[0].body.provider, provider.id);
    });
  }
}

for (const action of ['cancel form', 'edit provider', 'close settings', 'escape']) {
  test(`${action}: cancelling discard preserves provider draft`, async () => {
    const ui = setup();
    await ui.open();
    ui.context.fillProviderForm(ui.S.providers[1]);
    ui.render();
    ui.$('#p-name').value = 'Newer provider draft';
    if (action === 'cancel form') ui.$('#p-clear').onclick();
    if (action === 'edit provider') ui.click('Edit');
    if (action === 'close settings') ui.$('#settings-close').onclick();
    if (action === 'escape') {
      let prevented = false;
      ui.$('#settings').oncancel?.({ preventDefault() { prevented = true; } });
      if (!prevented) ui.$('#settings').close();
    }
    assert.equal(ui.prompts.length, 1, 'draft discard should request confirmation');
    assert.equal(ui.$('#p-name').value, 'Newer provider draft');
    assert.equal(ui.$('#settings').open, true);
  });
}

for (const action of ['cancel form', 'edit provider', 'close settings', 'escape']) {
  test(`${action}: a key-only draft survives cancellation and clears on confirmed discard`, async () => {
    const ui = setup();
    await ui.open();
    ui.context.fillProviderForm(ui.S.providers[1]);
    ui.render();
    const key = 'synthetic-unsaved-placeholder';
    ui.$('#p-key').value = key;
    const act = async () => {
      if (action === 'cancel form') ui.$('#p-clear').onclick();
      if (action === 'edit provider') await ui.click('Edit');
      if (action === 'close settings') ui.$('#settings-close').onclick();
      if (action === 'escape') {
        let prevented = false;
        ui.$('#settings').oncancel?.({ preventDefault() { prevented = true; } });
        if (!prevented) ui.$('#settings').close();
      }
    };
    await act();
    assert.equal(ui.prompts.length, 1);
    assert.ok(!ui.prompts[0].includes(key), 'the discard prompt must not echo the pasted key');
    assert.equal(ui.$('#p-key').value, key);
    assert.equal(ui.$('#settings').open, true);
    assert.equal(ui.$('#p-name').value, 'Second');
    ui.confirm(true);
    await act();
    assert.equal(ui.prompts.length, 2);
    assert.equal(ui.$('#p-key').value, '');
    if (action === 'close settings' || action === 'escape') assert.equal(ui.$('#settings').open, false);
    if (action === 'edit provider') assert.equal(ui.S.editingProvider?.id, 'one');
    if (action === 'cancel form') assert.equal(ui.$('#p-name').value, '');
  });
}

test('provider save completion keeps edits typed after submission', async () => {
  const ui = setup();
  await ui.open();
  ui.$('#p-name').value = 'Submitted provider';
  const saving = ui.$('#provider-form').onsubmit({ preventDefault() {} });
  ui.$('#p-name').value = 'Newer provider draft';
  const saved = { id: 'created', name: 'Submitted provider', type: 'openai', base_url: 'https://saved.invalid' };
  ui.S.providers.push(saved);
  ui.pending.find((p) => p.route === 'provider/save').resolve(saved);
  await saving;
  assert.equal(ui.$('#p-name').value, 'Newer provider draft');
});

test('completion of a prior save must not replace a different provider form', async () => {
  const ui = setup();
  await ui.open();
  ui.$('#p-name').value = 'Submitted provider';
  const saving = ui.$('#provider-form').onsubmit({ preventDefault() {} });
  ui.context.fillProviderForm(ui.S.providers[1]);
  const saved = { id: 'created', name: 'Submitted provider', type: 'openai', base_url: 'https://saved.invalid' };
  ui.S.providers.push(saved);
  ui.pending.find((p) => p.route === 'provider/save').resolve(saved);
  await saving;
  assert.equal(ui.$('#p-name').value, 'Second');
  assert.equal(ui.S.editingProvider?.id, 'two');
});

test('overlapping submissions must not create a duplicate provider', async () => {
  const ui = setup();
  await ui.open();
  ui.$('#p-name').value = 'Submitted provider';
  const first = ui.$('#provider-form').onsubmit({ preventDefault() {} });
  const second = ui.$('#provider-form').onsubmit({ preventDefault() {} });
  const saves = ui.pending.filter((p) => p.route === 'provider/save');
  assert.equal(saves.length, 1, 'a second provider save must wait for the first');
  saves[0].resolve({ id: 'created', name: 'Submitted provider' });
  await Promise.all([first, second]);
});

test('provider save completion preserves a key pasted after submission', async () => {
  const ui = setup();
  await ui.open();
  ui.$('#p-name').value = 'Synthetic submitted provider';
  const saving = ui.$('#provider-form').onsubmit({ preventDefault() {} });
  ui.$('#p-key').value = 'synthetic-newer-placeholder';
  ui.$('#p-key').oninput?.();
  ui.completeMetadata(ui.pending.find((request) => request.route === 'provider/save'));
  await saving;
  assert.equal(ui.$('#p-key').value, 'synthetic-newer-placeholder');
  assert.equal(ui.calls.filter((request) => request.route === 'key/set').length, 0,
    'the later pasted key belongs to a later submission');
});

test('failed metadata save retains a newer pasted key and visible retry error', async () => {
  const ui = setup();
  await ui.open();
  ui.$('#p-name').value = 'Synthetic provider draft';
  ui.$('#p-key').value = 'synthetic-submitted-placeholder';
  const saving = ui.$('#provider-form').onsubmit({ preventDefault() {} });
  ui.$('#p-key').value = 'synthetic-newer-placeholder';
  ui.$('#p-key').oninput?.();
  ui.pending.find((request) => request.route === 'provider/save').reject(new Error('Synthetic metadata failure'));
  await saving;
  assert.equal(ui.$('#p-error').hidden, false);
  assert.match(ui.$('#p-error').textContent, /Synthetic metadata failure/);
  assert.equal(ui.$('#p-name').value, 'Synthetic provider draft');
  assert.equal(ui.$('#p-key').value, 'synthetic-newer-placeholder');
  assert.equal(ui.calls.filter((request) => request.route === 'key/set').length, 0);
});

test('key-save failure retains a retryable draft and retry does not create another provider', async () => {
  const ui = setup({ keySaveFailures: 1 });
  await ui.open();
  ui.$('#p-name').value = 'Synthetic retry provider';
  ui.$('#p-url').value = 'https://retry.invalid/v1';
  const key = 'synthetic-retry-placeholder';
  ui.$('#p-key').value = key;
  const first = ui.$('#provider-form').onsubmit({ preventDefault() {} });
  const saved = ui.completeMetadata(ui.pending.find((request) => request.route === 'provider/save'));
  await first;
  assert.equal(ui.$('#p-error').hidden, false);
  assert.match(ui.$('#p-error').textContent, /Synthetic key storage failure/);
  const draft = { name: ui.$('#p-name').value, url: ui.$('#p-url').value, key: ui.$('#p-key').value };
  const beforeRetry = ui.pending.length;
  const retry = ui.$('#provider-form').onsubmit({ preventDefault() {} });
  const metadata = ui.pending.slice(beforeRetry).find((request) => request.route === 'provider/save');
  if (metadata) ui.completeMetadata(metadata);
  await retry;
  assert.deepEqual({ draft, created: ui.S.providers.filter((provider) => provider.id.startsWith('created-')).map((p) => p.id),
    storedKey: ui.storedKey(saved.id), keyAttempts: ui.calls.filter((request) => request.route === 'key/set').length },
  { draft: { name: 'Synthetic retry provider', url: 'https://retry.invalid/v1', key },
    created: [saved.id], storedKey: key, keyAttempts: 2 });
  assert.equal(ui.$('#p-key').value, '', 'successful retry clears the submitted key');
});

for (const [label, selector, event, value] of [
  ['URL input', '#p-url', 'oninput', 'https://changed.invalid/v1'],
  ['type change', '#p-type', 'onchange', 'anthropic'],
]) {
  test(`${label} immediately clears a pasted key and invalidates in-flight discovery`, async () => {
    const ui = setup();
    await ui.open();
    ui.context.fillProviderForm(ui.S.providers[0]);
    ui.$('#p-key').value = 'synthetic-original-placeholder';
    const discovery = ui.context.loadFormModels();
    ui.$(selector).value = value;
    ui.$(selector)[event]?.({ target: ui.$(selector) });
    const clearedImmediately = ui.$('#p-key').value === '';
    ui.pending.find((request) => request.route === 'provider/models').resolve({ models: [{ id: 'old', name: 'Old model' }] });
    await discovery;
    const text = (n) => typeof n === 'string' ? n : (n?.children || []).map(text).join(' ');
    assert.deepEqual({ clearedImmediately, staleCatalogShown: text(ui.$('#p-found')).includes('Old model') },
      { clearedImmediately: true, staleCatalogShown: false });
  });
}

test('editing URL before blur prevents queued discovery from sending the pasted key to the changed endpoint', async () => {
  const ui = setup();
  await ui.open();
  ui.context.fillProviderForm(ui.S.providers[0]);
  const key = 'synthetic-queued-placeholder';
  ui.$('#p-key').value = key;
  ui.$('#p-key').oninput();
  const changed = 'https://changed.invalid/v1';
  ui.$('#p-url').value = changed;
  ui.$('#p-url').oninput?.({ target: ui.$('#p-url') });
  const discovery = ui.timer();
  for (const request of ui.pending.filter((request) => request.route === 'provider/models')) request.resolve({ models: [] });
  await discovery;
  assert.equal(ui.calls.some((request) => request.route === 'provider/models'
    && request.body.base_url === changed && request.body.key === key), false,
  'a queued discovery must not carry the old pasted key to the edited address');
  assert.equal(ui.$('#p-key').value, '');
});

test('old model discovery cannot replace the newly selected provider status', async () => {
  const ui = setup();
  await ui.open();
  ui.$('#p-key').value = 'synthetic-placeholder';
  const pending = ui.context.loadFormModels();
  ui.context.fillProviderForm(ui.S.providers[1]);
  ui.pending.find((p) => p.route === 'provider/models').resolve({ models: [{ id: 'old', name: 'Old model' }] });
  await pending;
  assert.equal(ui.$('#p-found').hidden, true, 'old discovery must not populate the new provider form');
});

test('old discovery cannot populate results while a new input is waiting for debounce', async () => {
  const ui = setup();
  await ui.open();
  ui.$('#p-key').value = 'synthetic-first';
  const pending = ui.context.loadFormModels();
  ui.$('#p-key').value = 'synthetic-second';
  ui.$('#p-key').oninput();
  ui.pending.find((p) => p.route === 'provider/models').resolve({ models: [{ id: 'old', name: 'Old model' }] });
  await pending;
  const text = (n) => typeof n === 'string' ? n : (n?.children || []).map(text).join(' ');
  assert.doesNotMatch(text(ui.$('#p-found')), /Old model/, 'old discovery must not appear for the new input');
});

test('a later discovery response suppresses an earlier response after both requests start', async () => {
  const ui = setup();
  await ui.open();
  ui.$('#p-key').value = 'synthetic-first';
  const first = ui.context.loadFormModels();
  ui.$('#p-key').value = 'synthetic-second';
  const second = ui.context.loadFormModels();
  const requests = ui.pending.filter((p) => p.route === 'provider/models');
  requests[1].resolve({ models: [{ id: 'new', name: 'New model' }] });
  await second;
  requests[0].resolve({ models: [{ id: 'old', name: 'Old model' }] });
  await first;
  const text = (n) => typeof n === 'string' ? n : (n?.children || []).map(text).join(' ');
  assert.match(text(ui.$('#p-found')), /New model/);
  assert.doesNotMatch(text(ui.$('#p-found')), /Old model/);
});

test('manual model entry is offered when discovery lists no models', () => {
  const ui = setup();
  ui.S.providers = [ui.S.providers[0]];
  ui.S.models.one = { state: 'ready', models: [] };
  ui.context.renderModelMenu();
  const text = (n) => typeof n === 'string' ? n : (n?.children || []).map(text).join(' ');
  assert.match(text(ui.$('#model-list')), /Type a model name/);
});

test('pending confirmed deletion preserves later edits as an unsaved new provider and saves a new identity', async () => {
  const ui = setup({ deferDeletion: true });
  await ui.open();
  const deleted = ui.S.providers[0];
  ui.context.fillProviderForm(deleted);
  ui.confirm(true);
  ui.render();
  const deletion = ui.click('Delete');
  ui.$('#p-name').value = 'Synthetic newer draft';
  ui.$('#p-url').value = 'https://newer.invalid/v1';
  ui.$('#p-url').oninput();
  ui.$('#p-type').value = 'anthropic';
  ui.$('#p-type').onchange();
  const key = 'synthetic-newer-deletion-placeholder';
  ui.$('#p-key').value = key;
  ui.$('#p-key').oninput();
  ui.S.providers = ui.S.providers.filter((provider) => provider.id !== deleted.id);
  ui.pending.find((request) => request.route === 'provider/delete').resolve({});
  await deletion;
  assert.deepEqual({ name: ui.$('#p-name').value, url: ui.$('#p-url').value,
    type: ui.$('#p-type').value, key: ui.$('#p-key').value },
  { name: 'Synthetic newer draft', url: 'https://newer.invalid/v1', type: 'anthropic', key });
  assert.equal(ui.S.editingProvider, null, 'the draft must not stay bound to the deleted provider');
  assert.match(ui.$('#provider-form-title').textContent, /unsaved.*new|new.*unsaved/i);
  assert.match(ui.$('#p-key-state').textContent, /unsaved/i);
  ui.confirm(false);
  const prompts = ui.prompts.length;
  ui.$('#settings-close').onclick();
  assert.equal(ui.prompts.length, prompts + 1, 'the recovered new draft must remain protected');
  assert.equal(ui.$('#settings').open, true);
  const saving = ui.$('#provider-form').onsubmit({ preventDefault() {} });
  const request = ui.pending.find((item) => item.route === 'provider/save');
  assert.equal(request.body.id, undefined);
  assert.equal(request.body.base_url, 'https://newer.invalid/v1');
  assert.equal(request.body.type, 'anthropic');
  assert.equal(request.body.name, 'Synthetic newer draft');
  const created = ui.completeMetadata(request);
  await saving;
  assert.notEqual(created.id, deleted.id);
  assert.equal(ui.storedKey(created.id), key);
  const submitted = ui.calls.filter((call) => call.route === 'key/set').at(-1).body;
  assert.deepEqual([submitted.provider, submitted.type, submitted.base_url], [created.id, created.type, created.base_url]);
  assert.equal(ui.S.providers.some((provider) => provider.id === deleted.id), false);
});

for (const transition of ['close/reopen', 'another provider']) {
  test(`pending confirmed deletion cannot pollute ${transition} with its late completion`, async () => {
    const ui = setup({ deferDeletion: true });
    await ui.open();
    const deleted = ui.S.providers[0], other = ui.S.providers[1];
    ui.context.fillProviderForm(deleted);
    ui.confirm(true);
    ui.render();
    const deletion = ui.click('Delete');
    if (transition === 'close/reopen') {
      ui.$('#settings-close').onclick();
      await ui.open();
    } else ui.context.fillProviderForm(other);
    ui.$('#p-name').value = 'Synthetic current form';
    ui.$('#p-key').value = 'synthetic-current-form-placeholder';
    const title = ui.$('#provider-form-title').textContent;
    ui.S.providers = ui.S.providers.filter((provider) => provider.id !== deleted.id);
    ui.pending.find((request) => request.route === 'provider/delete').resolve({});
    await deletion;
    assert.equal(ui.$('#p-name').value, 'Synthetic current form');
    assert.equal(ui.$('#p-key').value, 'synthetic-current-form-placeholder');
    assert.equal(ui.S.editingProvider?.id, transition === 'another provider' ? other.id : undefined);
    assert.equal(ui.$('#provider-form-title').textContent, title);
    assert.equal(ui.$('#p-error').hidden, true);
    assert.equal(ui.$('#settings').open, true);
  });
}

test('confirmed deletion clears an unchanged draft normally', async () => {
  const ui = setup({ deferDeletion: true });
  await ui.open();
  const deleted = ui.S.providers[0];
  ui.context.fillProviderForm(deleted);
  ui.$('#p-key').value = 'synthetic-confirmed-placeholder';
  ui.confirm(true);
  ui.render();
  const deletion = ui.click('Delete');
  ui.S.providers = ui.S.providers.filter((provider) => provider.id !== deleted.id);
  ui.pending.find((request) => request.route === 'provider/delete').resolve({});
  await deletion;
  assert.equal(ui.$('#p-name').value, '');
  assert.equal(ui.$('#p-key').value, '');
  assert.equal(ui.S.editingProvider, null);
  assert.doesNotMatch(ui.$('#provider-form-title').textContent, /unsaved/i);
  const prompts = ui.prompts.length;
  ui.confirm(false);
  ui.$('#settings-close').onclick();
  assert.equal(ui.prompts.length, prompts);
  assert.equal(ui.$('#settings').open, false);
});
