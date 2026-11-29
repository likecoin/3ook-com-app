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

const vp8l = (size, dataLength) => (
  chunk('VP8L', [0x2f, ...le((size - 1) | ((size - 1) << 14), 4), ...new Array(dataLength).fill(0)])
);
const vp8 = (size, dataLength) => (
  chunk('VP8 ', [0, 0, 0, 0x9d, 0x01, 0x2a, ...le(size, 2), ...le(size, 2), ...new Array(dataLength).fill(0)])
);
const vp8x = (size, flags) => chunk('VP8X', [flags, 0, 0, 0, ...le(size - 1, 3), ...le(size - 1, 3)]);
const anmf = (size, duration, image, { x = 0, y = 0, height = size } = {}) => chunk('ANMF', [
  ...le(x / 2, 3), ...le(y / 2, 3), ...le(size - 1, 3), ...le(height - 1, 3), ...le(duration, 3), 0, ...image,
]);
const anim = chunk('ANIM', [0, 0, 0, 0, 0, 0]);
const webp = (...chunks) => new Uint8Array(riff(chunks));

const staticWebP = (size = 512, dataLength = 8) => webp(vp8l(size, dataLength));

function animatedWebP({ size = 512, frames = [100, 100], padding = 0 } = {}) {
  const pad = padding ? [chunk('JUNK', new Array(padding).fill(0))] : [];
  return webp(vp8x(size, 0x02), anim, ...frames.map((d) => anmf(size, d, vp8l(size, 8))), ...pad);
}

function png(width = 96, height = 96, padding = 0) {
  const be = (n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
  return new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ...be(13), ...ascii('IHDR'), ...be(width), ...be(height), 8, 6, 0, 0, 0, 0, 0, 0, 0,
    ...(padding ? [...be(padding), ...ascii('tEXt'), ...new Array(padding).fill(0), 0, 0, 0, 0] : []),
    ...be(4), ...ascii('IDAT'), 1, 2, 3, 4, 0, 0, 0, 0,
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
  const odd = [...ascii('WEBP'), ...ascii('VP8L'), ...le(7, 4), 0x2f, ...le(511 | (511 << 14), 4), 1, 2];
  assert.equal(inspectWebP(new Uint8Array([...ascii('RIFF'), ...le(odd.length, 4), ...odd])).width, 512);
});

test('inspectWebP accepts extended and lossy images that carry data', () => {
  const still = { width: 512, height: 512, animated: false, durationMs: 0, minFrameMs: 0 };
  const alpha = chunk('ALPH', [0, 1, 2, 3]);
  assert.deepEqual(inspectWebP(webp(vp8(512, 8))), still);
  assert.deepEqual(inspectWebP(webp(vp8x(512, 0x10), vp8l(512, 8))), still);
  assert.deepEqual(inspectWebP(webp(vp8x(512, 0x10), alpha, vp8(512, 8))), still);
  assert.equal(inspectWebP(webp(vp8x(512, 0x12), anim, anmf(512, 80, [...alpha, ...vp8(512, 8)]))).durationMs, 80);
});

test('inspectWebP rejects images without encoded data', () => {
  const alpha = chunk('ALPH', [0, 1, 2, 3]);
  const good = anmf(512, 100, vp8l(512, 8));
  const bad = {
    'VP8X alone': webp(vp8x(512, 0)),
    'VP8X with alpha only': webp(vp8x(512, 0x10), alpha),
    'VP8X and empty VP8L': webp(vp8x(512, 0), chunk('VP8L', [])),
    'VP8X and bad VP8 header': webp(vp8x(512, 0), chunk('VP8 ', new Array(30).fill(0))),
    'header-only VP8L': webp(vp8l(512, 0)),
    'header-only VP8': webp(vp8(512, 0)),
    'static with only frames': webp(vp8x(512, 0), good),
    'animated without frames': webp(vp8x(512, 0x02), anim, vp8l(512, 8)),
    'frame without image': webp(vp8x(512, 0x02), anim, good, anmf(512, 100, [])),
    'frame with alpha only': webp(vp8x(512, 0x02), anim, good, anmf(512, 100, alpha)),
    'frame with header-only image': webp(vp8x(512, 0x02), anim, anmf(512, 100, vp8l(512, 0)), good),
    'frame with bad image': webp(vp8x(512, 0x02), anim, anmf(512, 100, chunk('VP8L', new Array(20).fill(0)))),
    'frame image running past the frame': webp(vp8x(512, 0x02), anim, anmf(512, 100, vp8l(512, 8).slice(0, -4)), good),
  };
  for (const [name, bytes] of Object.entries(bad)) assert.equal(inspectWebP(bytes), null, name);
});

test('inspectWebP requires a still image to fill its VP8X canvas', () => {
  for (const image of [vp8l(256, 8), vp8(256, 8), vp8l(1024, 8)]) {
    assert.equal(inspectWebP(webp(vp8x(512, 0), image)), null);
  }
});

test('inspectWebP accepts partial frames inside the canvas', () => {
  const frames = [
    anmf(512, 100, vp8l(512, 8)),
    anmf(256, 100, vp8(256, 8), { x: 256, y: 256 }),
    anmf(2, 100, vp8l(2, 8), { x: 510 }),
    anmf(2, 100, vp8l(2, 8), { y: 510 }),
  ];
  assert.deepEqual(inspectWebP(webp(vp8x(512, 0x02), anim, ...frames)), {
    width: 512, height: 512, animated: true, durationMs: 400, minFrameMs: 100,
  });
});

test('inspectWebP rejects frames that disagree with their image or leave the canvas', () => {
  const bad = {
    'image smaller than frame': anmf(512, 100, vp8l(256, 8)),
    'image larger than frame': anmf(256, 100, vp8l(512, 8)),
    'image of another height': anmf(256, 100, vp8(256, 8), { height: 128 }),
    'past the right edge': anmf(256, 100, vp8l(256, 8), { x: 258 }),
    'past the bottom edge': anmf(256, 100, vp8l(256, 8), { y: 258 }),
    'larger than the canvas': anmf(514, 100, vp8l(514, 8)),
  };
  const good = anmf(512, 100, vp8l(512, 8));
  for (const [name, frame] of Object.entries(bad)) {
    assert.equal(inspectWebP(webp(vp8x(512, 0x02), anim, good, frame)), null, name);
  }
});

test('inspectWebP requires a complete ANIM chunk before the first frame', () => {
  const header = vp8x(512, 0x02);
  const frame = anmf(512, 100, vp8l(512, 8));
  assert.ok(inspectWebP(webp(header, anim, frame)));
  assert.ok(inspectWebP(webp(header, chunk('ICCP', [1, 2]), anim, frame, chunk('EXIF', [1, 2]), chunk('XMP ', [1]))));
  const bad = {
    missing: webp(header, frame, frame),
    empty: webp(header, chunk('ANIM', []), frame),
    short: webp(header, chunk('ANIM', [0, 0, 0, 0, 0]), frame),
    'after the first frame': webp(header, frame, anim, frame),
    'after all frames': webp(header, frame, anim),
  };
  for (const [name, bytes] of Object.entries(bad)) assert.equal(inspectWebP(bytes), null, name);
});

test('inspectWebP checks the chunk order of the container', () => {
  const frame = anmf(512, 100, vp8l(512, 8));
  const bad = {
    'VP8X after ANIM': webp(anim, vp8x(512, 0x02), frame),
    'VP8X after an image': webp(vp8l(512, 8), vp8x(512, 0)),
    'frames without VP8X': webp(anim, frame),
    'simple file not starting with its image': webp(chunk('JUNK', [1, 2]), vp8l(512, 8)),
    'two VP8X chunks': webp(vp8x(512, 0), vp8x(512, 0), vp8l(512, 8)),
    'animation with an image outside its frames': webp(vp8x(512, 0x02), anim, frame, vp8l(512, 8)),
  };
  for (const [name, bytes] of Object.entries(bad)) assert.equal(inspectWebP(bytes), null, name);
});

test('inspectPNG requires image data', () => {
  const bytes = png();
  const idat = bytes.length - 12 - 16;
  const without = [...bytes.slice(0, idat), ...bytes.slice(-12)];
  assert.equal(inspectPNG(new Uint8Array(without)), null);
  const empty = [...bytes.slice(0, idat), 0, 0, 0, 0, ...ascii('IDAT'), 0, 0, 0, 0, ...bytes.slice(-12)];
  assert.equal(inspectPNG(new Uint8Array(empty)), null);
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

test('downloadPack: Content-Length of an encoded body does not decide the size limit', async () => {
  const encoded = (files, bodies) => {
    const inner = fakeFetch(files, { bodies });
    const headers = { 'content-length': String(10 * 1024 * KB), 'content-encoding': 'gzip' };
    return async (url, init) => ({ ...(await inner(url, init)), headers: { get: (n) => headers[n] ?? null } });
  };
  for (const bodies of ['arrayBuffer', 'stream']) {
    const result = await downloadPack(BASE, encoded(packFiles(), bodies));
    assert.equal(result.stickers.length, 3);
    await assert.rejects(
      downloadPack(BASE, encoded(packFiles({ stickerBytes: () => staticWebP(512, 100 * KB) }), bodies)),
      { code: 'invalid_pack', message: `file exceeds ${100 * KB} bytes` },
    );
  }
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

test('downloadPack: assets resolve against the manifest URL after redirects', async () => {
  const moved = 'https://3ook.com/packs/v2/q-agent/manifest.json';
  const files = Object.fromEntries(Object.entries(packFiles()).map(([url, body]) => (
    [url === BASE ? url : url.replace('/sticker-packs/', '/packs/v2/'), body]
  )));
  const fetchFn = fakeFetch(files, { urls: { [BASE]: moved } });
  const result = await downloadPack(BASE, fetchFn);
  assert.equal(result.pack.tray, 'https://3ook.com/packs/v2/q-agent/tray.png');
  assert.deepEqual(fetchFn.calls.filter((url) => url.includes('/sticker-packs/')), [BASE]);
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
