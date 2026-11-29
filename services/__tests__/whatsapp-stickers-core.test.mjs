import assert from 'node:assert/strict';
import test from 'node:test';

import {
  StickerPackError,
  downloadPack,
  getStoreLinks,
  inspectPNG,
  inspectWebP,
  isAllowedStickerURL,
  parseManifest,
} from '../whatsapp-stickers-core.ts';

const BASE = 'https://3ook.com/sticker-packs/q-agent/manifest.json';

const ascii = (s) => [...s].map((c) => c.charCodeAt(0));
const le = (n, bytes) => Array.from({ length: bytes }, (_, i) => (n >>> (8 * i)) & 0xff);
const chunk = (type, data) => [...ascii(type), ...le(data.length, 4), ...data, ...(data.length & 1 ? [0] : [])];
const riff = (chunks) => {
  const body = [...ascii('WEBP'), ...chunks.flat()];
  return [...ascii('RIFF'), ...le(body.length, 4), ...body];
};

function staticWebP(size = 512, padding = 0) {
  const bits = (size - 1) | ((size - 1) << 14);
  const data = [0x2f, ...le(bits, 4), ...new Array(padding).fill(0)];
  return new Uint8Array(riff([chunk('VP8L', data)]));
}

function animatedWebP({ size = 512, frames = [100, 100], padding = 0 } = {}) {
  const vp8x = [0x02, 0, 0, 0, ...le(size - 1, 3), ...le(size - 1, 3)];
  const anmf = frames.map((d) => chunk('ANMF', [...le(0, 3), ...le(0, 3), ...le(size - 1, 3), ...le(size - 1, 3), ...le(d, 3), 0]));
  const pad = padding ? [chunk('JUNK', new Array(padding).fill(0))] : [];
  return new Uint8Array(riff([chunk('VP8X', vp8x), ...anmf, ...pad]));
}

function png(width = 96, height = 96, padding = 0) {
  const be = (n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
  return new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ...be(13), ...ascii('IHDR'), ...be(width), ...be(height), 8, 6, 0, 0, 0, 0, 0, 0, 0,
    ...(padding ? [...be(padding), ...ascii('tEXt'), ...new Array(padding).fill(0), 0, 0, 0, 0] : []),
    ...be(0), ...ascii('IEND'), 0xae, 0x42, 0x60, 0x82,
  ]);
}

function manifest(overrides = {}, count = 3) {
  return {
    identifier: 'q-agent',
    name: 'Q Agent',
    publisher: '3ook.com',
    trayImage: 'tray.png',
    animated: false,
    imageDataVersion: '1',
    stickers: Array.from({ length: count }, (_, i) => ({
      image: `${String(i + 1).padStart(2, '0')}.webp`,
      emojis: ['😀'],
    })),
    ...overrides,
  };
}

const rejects = (fn, code) =>
  assert.throws(fn, (e) => e instanceof StickerPackError && e.code === code);

test('isAllowedStickerURL', () => {
  assert.equal(isAllowedStickerURL('https://3ook.com/a'), true);
  for (const url of [
    'http://3ook.com/a',
    'https://x.3ook.com/a',
    'https://3ook.com.evil.com/a',
    'https://u@3ook.com/a',
    'https://u:p@3ook.com/a',
    'https://3ook.com:8443/a',
    'javascript:alert(1)',
    'not a url',
  ]) {
    assert.equal(isAllowedStickerURL(url), false, url);
  }
});

test('parseManifest resolves relative and absolute URLs', () => {
  const pack = parseManifest(
    manifest({ stickers: manifest().stickers.map((s, i) => (i === 0 ? { ...s, image: 'https://3ook.com/x/01.webp' } : s)) }),
    BASE,
  );
  assert.equal(pack.tray, 'https://3ook.com/sticker-packs/q-agent/tray.png');
  assert.equal(pack.stickers[0].url, 'https://3ook.com/x/01.webp');
  assert.equal(pack.stickers[1].url, 'https://3ook.com/sticker-packs/q-agent/02.webp');
});

test('parseManifest rejects invalid manifests', () => {
  const bad = [
    manifest({ stickers: [{ image: 'https://evil.com/a.webp', emojis: ['😀'] }, ...manifest().stickers] }),
    manifest({ trayImage: 'https://evil.com/t.png' }),
    manifest({ identifier: '..' }),
    manifest({ identifier: '.' }),
    manifest({ identifier: 'a/b' }),
    manifest({}, 2),
    manifest({}, 31),
    manifest({ stickers: manifest().stickers.map((s) => ({ ...s, emojis: [] })) }),
    manifest({ stickers: manifest().stickers.map((s) => ({ ...s, emojis: ['😀', '😁', '😂', '🤣'] })) }),
    manifest({ name: 'x'.repeat(129) }),
    manifest({ stickers: manifest().stickers.map((s) => ({ ...s, accessibilityText: 'x'.repeat(126) })) }),
    null,
    [],
  ];
  for (const m of bad) rejects(() => parseManifest(m, BASE), 'invalid_pack');
  // Animated packs allow longer accessibility text.
  parseManifest(
    manifest({ animated: true, stickers: manifest().stickers.map((s) => ({ ...s, accessibilityText: 'x'.repeat(255) })) }),
    BASE,
  );
  parseManifest(manifest({}, 30), BASE);
});

test('inspectWebP', () => {
  assert.deepEqual(inspectWebP(staticWebP()), { width: 512, height: 512, animated: false, durationMs: 0, minFrameMs: 0 });
  assert.deepEqual(inspectWebP(animatedWebP({ frames: [100, 40, 60] })), {
    width: 512, height: 512, animated: true, durationMs: 200, minFrameMs: 40,
  });
  assert.equal(inspectWebP(new Uint8Array([1, 2, 3])), null);
  assert.equal(inspectWebP(staticWebP().subarray(0, 24)), null);
});

test('inspectPNG', () => {
  assert.deepEqual(inspectPNG(png()), { width: 96, height: 96 });
  assert.equal(inspectPNG(new Uint8Array(30)), null);
});

const KB = 1024;

test('inspectWebP rejects every truncation', () => {
  for (const bytes of [staticWebP(512, 101), animatedWebP({ frames: [100, 40] })]) {
    assert.ok(inspectWebP(bytes));
    for (let n = 0; n < bytes.length; n++) assert.equal(inspectWebP(bytes.slice(0, n)), null, `${n}`);
  }
});

test('inspectWebP bounds chunks by the RIFF size', () => {
  const bytes = animatedWebP();
  // Bytes after the RIFF container are not part of the image.
  assert.ok(inspectWebP(new Uint8Array([...bytes, 1, 2, 3])));
  // A container that ends inside its last chunk.
  const short = bytes.slice();
  short[4] -= 4;
  assert.equal(inspectWebP(short), null);
  // Some encoders leave out the pad byte of a final odd chunk.
  const odd = [...ascii('WEBP'), ...ascii('VP8L'), ...le(5, 4), 0x2f, ...le(511 | (511 << 14), 4)];
  assert.equal(inspectWebP(new Uint8Array([...ascii('RIFF'), ...le(odd.length, 4), ...odd])).width, 512);
});

test('inspectPNG rejects every truncation', () => {
  const bytes = png(96, 96, 30);
  assert.deepEqual(inspectPNG(bytes), { width: 96, height: 96 });
  for (let n = 0; n < bytes.length; n++) assert.equal(inspectPNG(bytes.slice(0, n)), null, `${n}`);
});

function fakeFetch(files, { urls = {}, bodies = 'arrayBuffer' } = {}) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push(url);
    assert.ok(init.signal instanceof AbortSignal);
    const file = files[url];
    if (!file) return { ok: false, status: 404, url, headers: { get: () => null }, arrayBuffer: async () => new ArrayBuffer(0) };
    const bytes = typeof file === 'string' ? new TextEncoder().encode(file) : file;
    const response = {
      ok: true,
      status: 200,
      url: urls[url] ?? url,
      headers: { get: () => null },
      arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    };
    if (bodies === 'stream') {
      response.body = {
        getReader() {
          let sent = false;
          return {
            read: async () => (sent ? { done: true } : ((sent = true), { done: false, value: bytes })),
            cancel: async () => {},
          };
        },
      };
    }
    return response;
  };
  fn.calls = calls;
  return fn;
}

function packFiles({ animated = false, stickerBytes, count = 3 } = {}) {
  const files = { [BASE]: JSON.stringify(manifest({ animated }, count)), 'https://3ook.com/sticker-packs/q-agent/tray.png': png() };
  for (let i = 0; i < count; i++) {
    files[`https://3ook.com/sticker-packs/q-agent/${String(i + 1).padStart(2, '0')}.webp`] =
      stickerBytes?.(i) ?? (animated ? animatedWebP() : staticWebP());
  }
  return files;
}

const downloadRejects = (promise, code) =>
  assert.rejects(promise, (e) => e instanceof StickerPackError && e.code === code);

for (const bodies of ['arrayBuffer', 'stream']) {
  test(`downloadPack succeeds (${bodies})`, async () => {
    const result = await downloadPack(BASE, fakeFetch(packFiles(), { bodies }));
    assert.equal(result.pack.identifier, 'q-agent');
    assert.equal(result.stickers.length, 3);
    assert.deepEqual(result.tray, png());
  });
}

test('downloadPack succeeds with 30 animated stickers and bounded concurrency', async () => {
  const files = packFiles({ animated: true, count: 30 });
  let active = 0;
  let peak = 0;
  const inner = fakeFetch(files);
  const fn = async (url, init) => {
    active++;
    peak = Math.max(peak, active);
    await new Promise((r) => setTimeout(r, 2));
    try {
      return await inner(url, init);
    } finally {
      active--;
    }
  };
  const result = await downloadPack(BASE, fn);
  assert.equal(result.stickers.length, 30);
  assert.ok(peak <= 4, `peak ${peak}`);
});

test('downloadPack: a 404 sticker is download_failed', async () => {
  const files = packFiles();
  delete files['https://3ook.com/sticker-packs/q-agent/02.webp'];
  await downloadRejects(downloadPack(BASE, fakeFetch(files)), 'download_failed');
});

test('downloadPack: redirect to another host is download_failed', async () => {
  const sticker = 'https://3ook.com/sticker-packs/q-agent/01.webp';
  await downloadRejects(
    downloadPack(BASE, fakeFetch(packFiles(), { urls: { [sticker]: 'https://evil.com/01.webp' } })),
    'download_failed',
  );
  await downloadRejects(
    downloadPack(BASE, fakeFetch(packFiles(), { urls: { [BASE]: 'https://evil.com/m.json' } })),
    'download_failed',
  );
});

test('downloadPack: empty response.url fails closed', async () => {
  const sticker = 'https://3ook.com/sticker-packs/q-agent/01.webp';
  await downloadRejects(downloadPack(BASE, fakeFetch(packFiles(), { urls: { [sticker]: '' } })), 'download_failed');
  await downloadRejects(downloadPack(BASE, fakeFetch(packFiles(), { urls: { [BASE]: '' } })), 'download_failed');
});

test('downloadPack: limits are inclusive at the boundary', async () => {
  const exact = staticWebP(512, 100 * KB - 25);
  assert.equal(exact.length, 100 * KB);
  await downloadPack(BASE, fakeFetch(packFiles({ stickerBytes: () => exact })));
  await downloadPack(
    BASE,
    fakeFetch(packFiles({ animated: true, stickerBytes: () => animatedWebP({ frames: [8, 9992] }) })),
  );
  await downloadRejects(
    downloadPack(BASE, fakeFetch(packFiles({ stickerBytes: () => staticWebP(512, 100 * KB - 24) }))),
    'invalid_pack',
  );
});

test('downloadPack: oversized files are invalid_pack', async () => {
  const big = packFiles({ stickerBytes: () => staticWebP(512, 100 * KB) });
  await downloadRejects(downloadPack(BASE, fakeFetch(big)), 'invalid_pack');
  await downloadRejects(downloadPack(BASE, fakeFetch(big, { bodies: 'stream' })), 'invalid_pack');
  const bigAnimated = packFiles({ animated: true, stickerBytes: () => animatedWebP({ padding: 500 * KB }) });
  await downloadRejects(downloadPack(BASE, fakeFetch(bigAnimated)), 'invalid_pack');
  const files = packFiles();
  files['https://3ook.com/sticker-packs/q-agent/tray.png'] = png(96, 96, 50 * KB);
  await downloadRejects(downloadPack(BASE, fakeFetch(files)), 'invalid_pack');
  files[BASE] = 'x'.repeat(65 * KB);
  await downloadRejects(downloadPack(BASE, fakeFetch(files)), 'invalid_pack');
});

test('downloadPack: content-length over the limit is rejected', async () => {
  const files = packFiles();
  const inner = fakeFetch(files);
  const fn = async (url, init) => {
    const r = await inner(url, init);
    return { ...r, headers: { get: (n) => (n === 'content-length' ? String(10 * 1024 * KB) : null) } };
  };
  await downloadRejects(downloadPack(BASE, fn), 'invalid_pack');
});

test('downloadPack: format violations are invalid_pack', async () => {
  // Animated pack with a static sticker mixed in.
  await downloadRejects(
    downloadPack(BASE, fakeFetch(packFiles({ animated: true, stickerBytes: (i) => (i === 1 ? staticWebP() : animatedWebP()) }))),
    'invalid_pack',
  );
  await downloadRejects(
    downloadPack(BASE, fakeFetch(packFiles({ stickerBytes: (i) => (i === 1 ? animatedWebP() : staticWebP()) }))),
    'invalid_pack',
  );
  await downloadRejects(downloadPack(BASE, fakeFetch(packFiles({ stickerBytes: () => staticWebP(256) }))), 'invalid_pack');
  await downloadRejects(
    downloadPack(BASE, fakeFetch(packFiles({ animated: true, stickerBytes: () => animatedWebP({ frames: [4, 100] }) }))),
    'invalid_pack',
  );
  await downloadRejects(
    downloadPack(BASE, fakeFetch(packFiles({ animated: true, stickerBytes: () => animatedWebP({ frames: [6000, 4001] }) }))),
    'invalid_pack',
  );
  const files = packFiles();
  files['https://3ook.com/sticker-packs/q-agent/tray.png'] = png(128, 128);
  await downloadRejects(downloadPack(BASE, fakeFetch(files)), 'invalid_pack');
  files[BASE] = '{not json';
  await downloadRejects(downloadPack(BASE, fakeFetch(files)), 'invalid_pack');
  await downloadRejects(downloadPack('https://evil.com/m.json', fakeFetch(files)), 'invalid_pack');
});

test('downloadPack: a hung request is aborted after 20 seconds', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const hung = (url, init) =>
    new Promise((_, reject) => {
      init.signal.addEventListener('abort', () => reject(new Error('aborted')));
    });
  const promise = downloadPack(BASE, hung);
  t.mock.timers.tick(20_000);
  await downloadRejects(promise, 'download_failed');
});

// expo/fetch can leave a body read pending forever when it is cancelled before streaming starts.
test('downloadPack: a hung body read that ignores abort still times out', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const inner = fakeFetch(packFiles());
  const promise = downloadPack(BASE, async (url, init) => {
    const response = await inner(url, init);
    response.body = { getReader: () => ({ read: () => new Promise(() => {}), cancel: async () => {} }) };
    return response;
  });
  promise.catch(() => {});
  await new Promise((r) => setImmediate(r));
  t.mock.timers.tick(20_000);
  await downloadRejects(promise, 'download_failed');
});

test('downloadPack: a failed sticker does not wait for a sibling read that ignores abort', { timeout: 2000 }, async () => {
  const files = packFiles();
  delete files['https://3ook.com/sticker-packs/q-agent/02.webp'];
  const inner = fakeFetch(files);
  await downloadRejects(downloadPack(BASE, async (url, init) => {
    const response = await inner(url, init);
    if (url.endsWith('01.webp')) {
      response.body = { getReader: () => ({ read: () => new Promise(() => {}), cancel: async () => {} }) };
    }
    return response;
  }), 'download_failed');
});

test('downloadPack: a rejected response aborts its request', async () => {
  const signals = new Map();
  const inner = fakeFetch(packFiles(), { urls: { [BASE]: 'https://evil.com/m.json' } });
  await downloadRejects(downloadPack(BASE, (url, init) => {
    signals.set(url, init.signal);
    return inner(url, init);
  }), 'download_failed');
  assert.equal(signals.get(BASE).aborted, true);
});

test('downloadPack: a body shorter than content-length is download_failed', async () => {
  const sticker = 'https://3ook.com/sticker-packs/q-agent/01.webp';
  const withHeaders = (extra) => {
    const inner = fakeFetch(packFiles({ stickerBytes: (i) => (i === 0 ? staticWebP(512, 100).slice(0, 60) : staticWebP()) }));
    return async (url, init) => {
      const response = await inner(url, init);
      const headers = { 'content-length': '126', ...extra };
      return url === sticker ? { ...response, headers: { get: (n) => headers[n] ?? null } } : response;
    };
  };
  await downloadRejects(downloadPack(BASE, withHeaders({})), 'download_failed');
  // Content-Length counts compressed bytes here, so it says nothing about the body read.
  await downloadRejects(downloadPack(BASE, withHeaders({ 'content-encoding': 'gzip' })), 'invalid_pack');
});

test('downloadPack: a complete encoded body may be shorter than Content-Length', async () => {
  const inner = fakeFetch(packFiles());
  const result = await downloadPack(BASE, async (url, init) => {
    const response = await inner(url, init);
    const headers = { 'content-length': '2048', 'content-encoding': 'gzip' };
    return { ...response, headers: { get: (n) => headers[n] ?? null } };
  });
  assert.equal(result.stickers.length, 3);
});

test('downloadPack: the first real error is reported, not a sibling abort', async () => {
  const files = packFiles();
  delete files['https://3ook.com/sticker-packs/q-agent/02.webp'];
  const inner = fakeFetch(files);
  // The tray is worker 0 and hangs until aborted, so it fails second but sits first in the list.
  const fn = (url, init) => (
    url.endsWith('tray.png')
      ? new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new Error('Canceled'))))
      : inner(url, init)
  );
  await assert.rejects(downloadPack(BASE, fn), { code: 'download_failed', message: 'HTTP 404' });
});

test('downloadPack: a timeout says so', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const promise = downloadPack(BASE, (url, init) => new Promise((_, reject) => {
    init.signal.addEventListener('abort', () => reject(new Error('Canceled')));
  }));
  t.mock.timers.tick(20_000);
  await assert.rejects(promise, { code: 'download_failed', message: 'timed out after 20000 ms' });
});

test('downloadPack: reports the manifest before images are fetched', async () => {
  const files = packFiles();
  delete files['https://3ook.com/sticker-packs/q-agent/02.webp'];
  const seen = [];
  await downloadRejects(downloadPack(BASE, fakeFetch(files), (pack) => seen.push(pack.identifier)), 'download_failed');
  assert.deepEqual(seen, ['q-agent']);
  files[BASE] = '{}';
  await downloadRejects(downloadPack(BASE, fakeFetch(files), () => assert.fail('not validated')), 'invalid_pack');
});

test('downloadPack: a network error is download_failed', async () => {
  await downloadRejects(
    downloadPack(BASE, async () => {
      throw new TypeError('Network request failed');
    }),
    'download_failed',
  );
});

test('getStoreLinks', () => {
  assert.deepEqual(getStoreLinks('q-agent'), {
    ios: 'https://apps.apple.com/app/id6757783481?pt=128517088&ct=q-agent&mt=8',
    android:
      'https://play.google.com/store/apps/details?id=land.liker.book3app&referrer=utm_source%3Dwhatsapp%26utm_medium%3Dsticker%26utm_campaign%3Dq-agent',
  });
  assert.equal(getStoreLinks('a.b/c').ios.includes('ct=a_b_c&'), true);
  assert.equal(getStoreLinks('x'.repeat(60)).ios.includes(`ct=${'x'.repeat(40)}&`), true);
});
