import assert from 'node:assert/strict';
import test from 'node:test';

import {
  StickerPackError,
  deliverWhenActive,
  getStoreLinks,
  runAddPack,
  toNativeStickerPack,
} from '../whatsapp-stickers-core.ts';

const MANIFEST_URL = 'https://3ook.com/sticker-packs/q-agent/manifest.json';
const MESSAGE = { type: 'addWhatsAppStickerPack', requestId: 'req-1', manifestUrl: MANIFEST_URL };

const DOWNLOADED = {
  pack: {
    identifier: 'q-agent',
    name: 'Q Agent',
    publisher: '3ook.com',
    animated: true,
    imageDataVersion: '2',
    publisherWebsite: 'https://3ook.com',
    tray: 'https://3ook.com/sticker-packs/q-agent/tray.png',
    stickers: [
      { url: 'https://3ook.com/a.webp', emojis: ['😀'], accessibilityText: 'Hi' },
      { url: 'https://3ook.com/b.webp', emojis: ['😁', '🎉'] },
    ],
  },
  tray: new Uint8Array([1]),
  stickers: [new Uint8Array([2]), new Uint8Array([3])],
};

const nativeError = (code) => Object.assign(new Error(`native ${code}`), { code });

function setup(overrides = {}) {
  const calls = [];
  const tracked = [];
  const step = (name, fallback) => async (...args) => {
    calls.push(name);
    return (overrides[name] ?? fallback)(...args);
  };
  const deps = {
    isInstalled: step('isInstalled', () => true),
    download: step('download', (url, onManifest) => {
      onManifest(DOWNLOADED.pack);
      return DOWNLOADED;
    }),
    stage: step('stage', (d) => toNativeStickerPack(d, 'file:///cache/x/')),
    send: step('send', () => 'handedOff'),
    cleanup: step('cleanup', () => {}),
    track: (event, props) => {
      tracked.push([event, props]);
      overrides.track?.();
    },
  };
  return { deps, calls, tracked };
}

function deferred() {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function assertTracked(tracked, packId, status, code) {
  assert.deepEqual(tracked, [
    ['whatsapp_sticker_pack_result', { pack_id: packId, status, code }],
  ]);
}

for (const status of ['handedOff', 'added', 'cancelled']) {
  test(`native ${status} is reported as is`, async () => {
    const { deps, calls, tracked } = setup({ send: () => status });
    assert.deepEqual(await runAddPack(MESSAGE, deps), {
      type: 'whatsappStickerPackResult', requestId: 'req-1', status,
    });
    assert.deepEqual(calls, ['isInstalled', 'download', 'stage', 'send', 'cleanup']);
    assertTracked(tracked, 'q-agent', status, null);
  });
}

test('each step receives the previous output', async () => {
  const seen = {};
  const { deps } = setup({
    download: (url) => { seen.url = url; return DOWNLOADED; },
    stage: (d) => { seen.downloaded = d; return 'native pack'; },
    send: (p) => { seen.pack = p; return 'added'; },
  });
  await runAddPack(MESSAGE, deps);
  assert.deepEqual(seen, { url: MANIFEST_URL, downloaded: DOWNLOADED, pack: 'native pack' });
});

test('missing WhatsApp skips the download', async () => {
  const { deps, calls, tracked } = setup({ isInstalled: () => false });
  const result = await runAddPack(MESSAGE, deps);
  assert.equal(result.status, 'error');
  assert.equal(result.code, 'whatsapp_not_installed');
  assert.deepEqual(calls, ['isInstalled', 'cleanup']);
  assertTracked(tracked, null, 'error', 'whatsapp_not_installed');
});

for (const [native, code] of [
  ['ERR_WHATSAPP_NOT_INSTALLED', 'whatsapp_not_installed'],
  ['ERR_INVALID_PACK', 'invalid_pack'],
  ['ERR_BUSY', 'busy'],
  ['ERR_UNAVAILABLE', 'unsupported'],
  ['ERR_ACTIVITY_DESTROYED', 'unknown'],
  ['ERR_MISSING_ACTIVITY', 'unknown'],
  ['toString', 'unknown'],
  [undefined, 'unknown'],
]) {
  test(`native error ${native} maps to ${code}`, async () => {
    const { deps, calls, tracked } = setup({ send: () => { throw nativeError(native); } });
    assert.deepEqual(await runAddPack(MESSAGE, deps), {
      type: 'whatsappStickerPackResult',
      requestId: 'req-1',
      status: 'error',
      code,
      message: `native ${native}`,
    });
    assert.equal(calls.at(-1), 'cleanup');
    assertTracked(tracked, 'q-agent', 'error', code);
  });
}

for (const code of ['invalid_pack', 'download_failed', 'unsupported']) {
  test(`core error ${code} passes through`, async () => {
    const { deps, calls, tracked } = setup({ download: () => { throw new StickerPackError(code, 'why'); } });
    const result = await runAddPack(MESSAGE, deps);
    assert.equal(result.code, code);
    assert.equal(result.message, 'why');
    assert.deepEqual(calls, ['isInstalled', 'download', 'cleanup']);
    assertTracked(tracked, null, 'error', code);
  });
}

test('a failure after the manifest parsed keeps the pack id', async () => {
  const { deps, tracked } = setup({
    download: (url, onManifest) => {
      onManifest(DOWNLOADED.pack);
      throw new StickerPackError('download_failed', 'HTTP 404');
    },
  });
  assert.equal((await runAddPack(MESSAGE, deps)).code, 'download_failed');
  assertTracked(tracked, 'q-agent', 'error', 'download_failed');
});

test('any step that throws something odd still gives one unknown result', async () => {
  for (const name of ['isInstalled', 'stage', 'send']) {
    for (const thrown of [new Error('disk full'), 'text', null, undefined]) {
      const { deps, calls, tracked } = setup({ [name]: () => { throw thrown; } });
      const result = await runAddPack(MESSAGE, deps);
      assert.equal(result.status, 'error');
      assert.equal(result.code, 'unknown');
      assert.equal(calls.at(-1), 'cleanup');
      assert.equal(tracked.length, 1);
    }
  }
});

test('missing or disallowed manifestUrl is invalid_pack without touching anything', async () => {
  for (const manifestUrl of [undefined, null, 7, '', 'nope', 'https://evil.com/m.json', 'http://3ook.com/m.json']) {
    const { deps, calls, tracked } = setup();
    const result = await runAddPack({ ...MESSAGE, manifestUrl }, deps);
    assert.equal(result.status, 'error');
    assert.equal(result.code, 'invalid_pack');
    assert.equal(result.requestId, 'req-1');
    assert.deepEqual(calls, ['cleanup']);
    assertTracked(tracked, null, 'error', 'invalid_pack');
  }
});

test('non-string requestId becomes an empty string', async () => {
  for (const requestId of [undefined, null, 1, {}]) {
    const { deps, tracked } = setup();
    const result = await runAddPack({ ...MESSAGE, requestId }, deps);
    assert.equal(result.requestId, '');
    assert.equal(result.status, 'handedOff');
    assert.equal(tracked.length, 1);
  }
});

test('a concurrent request is busy, leaves the first one alone, and the next works', async () => {
  const gate = deferred();
  const first = setup({ send: () => gate.promise });
  const running = runAddPack(MESSAGE, first.deps);

  const second = setup();
  assert.deepEqual(await runAddPack({ ...MESSAGE, requestId: 'req-2' }, second.deps), {
    type: 'whatsappStickerPackResult',
    requestId: 'req-2',
    status: 'error',
    code: 'busy',
    message: 'another sticker pack is being added',
  });
  // Cleaning up here would delete the files the first request still needs.
  assert.deepEqual(second.calls, []);
  assertTracked(second.tracked, null, 'error', 'busy');

  gate.resolve('added');
  assert.equal((await running).status, 'added');
  assert.equal((await running).requestId, 'req-1');
  assert.equal((await runAddPack(MESSAGE, setup().deps)).status, 'handedOff');
});

test('an invalid request does not clean up after a running one', async () => {
  const gate = deferred();
  const running = runAddPack(MESSAGE, setup({ send: () => gate.promise }).deps);
  const invalid = setup();
  const result = await runAddPack({ ...MESSAGE, manifestUrl: undefined }, invalid.deps);
  assert.equal(result.status, 'error');
  assert.deepEqual(invalid.calls, []);
  assert.equal(invalid.tracked.length, 1);
  gate.resolve('added');
  await running;
});

test('the slot is freed after a failure', async () => {
  await runAddPack(MESSAGE, setup({ download: () => { throw new Error('x'); } }).deps);
  assert.equal((await runAddPack(MESSAGE, setup().deps)).status, 'handedOff');
});

test('the slot stays taken until cleanup is done', async () => {
  const gate = deferred();
  const reached = deferred();
  const running = runAddPack(MESSAGE, setup({ cleanup: () => { reached.resolve(); return gate.promise; } }).deps);
  await reached.promise;
  assert.equal((await runAddPack(MESSAGE, setup().deps)).code, 'busy');
  gate.resolve();
  await running;
});

test('failing cleanup or analytics does not change the result', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const boom = () => { throw new Error('boom'); };
  const { deps } = setup({ cleanup: boom, track: boom });
  assert.equal((await runAddPack(MESSAGE, deps)).status, 'handedOff');
  assert.equal(warn.mock.callCount(), 2);
  assert.equal((await runAddPack(MESSAGE, setup().deps)).status, 'handedOff');
});

test('toNativeStickerPack uses generated names and manifest metadata', () => {
  const links = getStoreLinks('q-agent');
  assert.deepEqual(toNativeStickerPack(DOWNLOADED, 'file:///cache/x/'), {
    identifier: 'q-agent',
    name: 'Q Agent',
    publisher: '3ook.com',
    animated: true,
    imageDataVersion: '2',
    publisherWebsite: 'https://3ook.com',
    iosStoreLink: links.ios,
    androidStoreLink: links.android,
    directory: 'file:///cache/x/',
    trayFile: 'tray.png',
    stickers: [
      { file: 'sticker-0.webp', emojis: ['😀'], accessibilityText: 'Hi' },
      { file: 'sticker-1.webp', emojis: ['😁', '🎉'] },
    ],
  });
});

function fakeAppState(initial) {
  const listeners = new Set();
  return {
    currentState: initial,
    listeners,
    addEventListener(type, listener) {
      assert.equal(type, 'change');
      listeners.add(listener);
      return { remove: () => listeners.delete(listener) };
    },
    emit(state) {
      this.currentState = state;
      // A copy, so a listener already being notified still gets called after its removal.
      for (const listener of [...listeners]) listener(state);
    },
  };
}

const HANDED_OFF = { type: 'whatsappStickerPackResult', requestId: 'r', status: 'handedOff' };
const ADDED = { ...HANDED_OFF, status: 'added' };

for (const state of ['active', 'unknown', null, undefined]) {
  test(`a result is delivered at once when the app is ${state}`, () => {
    const app = fakeAppState(state);
    const sent = [];
    deliverWhenActive(ADDED, (r) => sent.push(r), app);
    assert.deepEqual(sent, [ADDED]);
    assert.equal(app.listeners.size, 0);
    app.emit('active');
    assert.equal(sent.length, 1);
  });
}

for (const state of ['background', 'inactive']) {
  test(`a result is held while the app is ${state} and delivered once`, () => {
    const app = fakeAppState(state);
    const sent = [];
    deliverWhenActive(ADDED, (r) => sent.push(r), app);
    assert.deepEqual(sent, []);
    const [listener] = app.listeners;
    app.emit('active');
    assert.deepEqual(sent, [ADDED]);
    assert.equal(app.listeners.size, 0);
    listener('active');
    app.emit('background');
    app.emit('active');
    assert.equal(sent.length, 1);
  });
}

test('inactive to background to active delivers once, on active', () => {
  const app = fakeAppState('inactive');
  const sent = [];
  deliverWhenActive(ADDED, (r) => sent.push(r), app);
  app.emit('background');
  app.emit('inactive');
  assert.deepEqual(sent, []);
  app.emit('active');
  assert.deepEqual(sent, [ADDED]);
});

test('handedOff waits out the switch to WhatsApp before looking at the app state', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const app = fakeAppState('active');
  const sent = [];
  deliverWhenActive(HANDED_OFF, (r) => sent.push(r), app);
  app.emit('inactive');
  app.emit('background');
  t.mock.timers.tick(1000);
  assert.deepEqual(sent, []);
  app.emit('active');
  assert.deepEqual(sent, [HANDED_OFF]);
  t.mock.timers.tick(10_000);
  assert.equal(sent.length, 1);
});

test('handedOff is still delivered when the app never leaves the foreground', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const app = fakeAppState('active');
  const sent = [];
  deliverWhenActive(HANDED_OFF, (r) => sent.push(r), app);
  t.mock.timers.tick(999);
  assert.deepEqual(sent, []);
  t.mock.timers.tick(1);
  assert.deepEqual(sent, [HANDED_OFF]);
  assert.equal(app.listeners.size, 0);
});
