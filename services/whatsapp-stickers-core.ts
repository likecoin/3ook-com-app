// Pure validation and download logic for WhatsApp sticker packs.
// Must not import expo or react-native, so Node can run it directly.

import type { NativeStickerPack, SendStickerPackResult } from '../modules/whatsapp-stickers';

export type StickerPackErrorCode =
  | 'whatsapp_not_installed'
  | 'invalid_pack'
  | 'download_failed'
  | 'unsupported'
  | 'busy'
  | 'unknown';

export class StickerPackError extends Error {
  code: StickerPackErrorCode;

  constructor(code: StickerPackErrorCode, message?: string) {
    super(message ?? code);
    this.name = 'StickerPackError';
    this.code = code;
  }
}

export interface ParsedSticker {
  url: string;
  emojis: string[];
  accessibilityText?: string;
}

export interface ParsedStickerPack {
  identifier: string;
  name: string;
  publisher: string;
  animated: boolean;
  imageDataVersion: string;
  publisherWebsite?: string;
  privacyPolicyWebsite?: string;
  licenseAgreementWebsite?: string;
  tray: string;
  stickers: ParsedSticker[];
}

export interface DownloadedPack {
  pack: ParsedStickerPack;
  tray: Uint8Array;
  stickers: Uint8Array[];
}

export interface FetchResponseLike {
  ok: boolean;
  status: number;
  url: string;
  headers: { get(name: string): string | null };
  body?: { getReader(): { read(): Promise<{ done: boolean; value?: Uint8Array }>; cancel(): Promise<void> } } | null;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export type FetchLike = (
  url: string,
  init: { signal: AbortSignal },
) => Promise<FetchResponseLike>;

const KB = 1024;
const MANIFEST_MAX_BYTES = 64 * KB;
const STATIC_MAX_BYTES = 100 * KB;
const ANIMATED_MAX_BYTES = 500 * KB;
const TRAY_MAX_BYTES = 50 * KB;
const STICKER_SIZE = 512;
const TRAY_SIZE = 96;
const MAX_DURATION_MS = 10_000;
const MIN_FRAME_MS = 8;
const MIN_STICKERS = 3;
const MAX_STICKERS = 30;
const TIMEOUT_MS = 20_000;
const CONCURRENCY = 4;
const IDENTIFIER_PATTERN = /^[A-Za-z0-9_.-]{1,128}$/;

export function isAllowedStickerURL(url: string): boolean {
  try {
    const u = new URL(url);
    return (
      u.protocol === 'https:'
      && u.hostname === '3ook.com'
      && u.port === ''
      && u.username === ''
      && u.password === ''
    );
  } catch {
    return false;
  }
}

function invalid(message: string): never {
  throw new StickerPackError('invalid_pack', message);
}

function requireString(value: unknown, field: string, maxLength: number): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > maxLength) {
    invalid(`${field} must be a string of 1-${maxLength} characters`);
  }
  return value;
}

function optionalWebsite(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') return invalid(`${field} must be a string`);
  try {
    const u = new URL(value);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error();
  } catch {
    return invalid(`${field} must be an http(s) URL`);
  }
  return value;
}

function resolveAllowedURL(value: unknown, base: string, field: string): string {
  if (typeof value !== 'string' || value.length === 0) invalid(`${field} missing`);
  let resolved: string;
  try {
    resolved = new URL(value, base).href;
  } catch {
    return invalid(`${field} is not a valid URL`);
  }
  if (!isAllowedStickerURL(resolved)) invalid(`${field} is not an allowed URL`);
  return resolved;
}

export function parseManifest(raw: unknown, manifestUrl: string): ParsedStickerPack {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    invalid('manifest must be an object');
  }
  const m = raw as Record<string, unknown>;

  const identifier = m.identifier;
  if (
    typeof identifier !== 'string'
    || !IDENTIFIER_PATTERN.test(identifier)
    || identifier === '.'
    || identifier === '..'
  ) {
    invalid('identifier is invalid');
  }
  const name = requireString(m.name, 'name', 128);
  const publisher = requireString(m.publisher, 'publisher', 128);
  if (typeof m.animated !== 'boolean') invalid('animated must be a boolean');
  const animated = m.animated;
  const imageDataVersion = requireString(m.imageDataVersion, 'imageDataVersion', 128);
  const tray = resolveAllowedURL(m.trayImage, manifestUrl, 'trayImage');

  const rawStickers = m.stickers;
  if (
    !Array.isArray(rawStickers)
    || rawStickers.length < MIN_STICKERS
    || rawStickers.length > MAX_STICKERS
  ) {
    invalid(`stickers must have ${MIN_STICKERS}-${MAX_STICKERS} items`);
  }
  const accessibilityLimit = animated ? 255 : 125;
  const stickers = rawStickers.map((item: unknown, i): ParsedSticker => {
    if (typeof item !== 'object' || item === null) invalid(`stickers[${i}] must be an object`);
    const s = item as Record<string, unknown>;
    const url = resolveAllowedURL(s.image, manifestUrl, `stickers[${i}].image`);
    const emojis = s.emojis;
    if (
      !Array.isArray(emojis)
      || emojis.length < 1
      || emojis.length > 3
      || !emojis.every((e) => typeof e === 'string' && e.length > 0)
    ) {
      invalid(`stickers[${i}].emojis must have 1-3 emoji`);
    }
    const result: ParsedSticker = { url, emojis: emojis as string[] };
    if (s.accessibilityText !== undefined) {
      if (typeof s.accessibilityText !== 'string' || s.accessibilityText.length > accessibilityLimit) {
        invalid(`stickers[${i}].accessibilityText is too long`);
      }
      result.accessibilityText = s.accessibilityText;
    }
    return result;
  });

  const pack: ParsedStickerPack = {
    identifier,
    name,
    publisher,
    animated,
    imageDataVersion,
    tray,
    stickers,
  };
  const publisherWebsite = optionalWebsite(m.publisherWebsite, 'publisherWebsite');
  const privacyPolicyWebsite = optionalWebsite(m.privacyPolicyWebsite, 'privacyPolicyWebsite');
  const licenseAgreementWebsite = optionalWebsite(m.licenseAgreementWebsite, 'licenseAgreementWebsite');
  if (publisherWebsite) pack.publisherWebsite = publisherWebsite;
  if (privacyPolicyWebsite) pack.privacyPolicyWebsite = privacyPolicyWebsite;
  if (licenseAgreementWebsite) pack.licenseAgreementWebsite = licenseAgreementWebsite;
  return pack;
}

const u24 = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8) | (b[o + 2] << 16);
const u32 = (b: Uint8Array, o: number) => (u24(b, o) | (b[o + 3] << 24)) >>> 0;
const tag = (b: Uint8Array, o: number) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);

export interface WebPInfo {
  width: number;
  height: number;
  animated: boolean;
  durationMs: number;
  minFrameMs: number;
}

interface RIFFChunk {
  type: string;
  data: number;
  size: number;
}

function readChunks(bytes: Uint8Array, start: number, end: number): RIFFChunk[] | null {
  const chunks: RIFFChunk[] = [];
  let offset = start;
  while (offset < end) {
    if (offset + 8 > end) return null;
    const size = u32(bytes, offset + 4);
    const data = offset + 8;
    if (data + size > end) return null;
    chunks.push({ type: tag(bytes, offset), data, size });
    offset = data + size + (size & 1);
  }
  return chunks;
}

const isEncodedImage = (c: RIFFChunk) => c.type === 'VP8L' || c.type === 'VP8 ';

// Size of the first encoded image, or null when there is none or it has no data after its header.
function inspectEncodedImage(bytes: Uint8Array, chunks: RIFFChunk[]): { width: number; height: number } | null {
  const image = chunks.find(isEncodedImage);
  if (!image) return null;
  const { type, data, size } = image;
  if (type === 'VP8L') {
    if (size <= 5 || bytes[data] !== 0x2f) return null;
    const bits = u32(bytes, data + 1);
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  if (size <= 10 || bytes[data + 3] !== 0x9d || bytes[data + 4] !== 0x01 || bytes[data + 5] !== 0x2a) {
    return null;
  }
  return {
    width: (bytes[data + 6] | (bytes[data + 7] << 8)) & 0x3fff,
    height: (bytes[data + 8] | (bytes[data + 9] << 8)) & 0x3fff,
  };
}

export function inspectWebP(bytes: Uint8Array): WebPInfo | null {
  if (bytes.length < 20 || tag(bytes, 0) !== 'RIFF' || tag(bytes, 8) !== 'WEBP') return null;
  const end = u32(bytes, 4) + 8;
  if (end > bytes.length) return null;
  const chunks = readChunks(bytes, 12, end);
  if (!chunks) return null;

  // VP8X comes first in an extended file; a simple file starts with its only image.
  const [first, ...rest] = chunks;
  if (!first || rest.some((c) => c.type === 'VP8X')) return null;
  const extended = first.type === 'VP8X' ? first : undefined;
  if (extended ? extended.size < 10 : !isEncodedImage(first)) return null;
  const canvas = extended && {
    width: u24(bytes, extended.data + 4) + 1,
    height: u24(bytes, extended.data + 7) + 1,
  };

  if (!extended || !canvas || (bytes[extended.data] & 0x02) === 0) {
    const image = inspectEncodedImage(bytes, chunks);
    if (!image) return null;
    if (canvas && (image.width !== canvas.width || image.height !== canvas.height)) return null;
    return { ...image, animated: false, durationMs: 0, minFrameMs: 0 };
  }

  // An animation keeps every image inside its frames, and declares ANIM before the first one.
  if (rest.some(isEncodedImage)) return null;
  const firstFrame = rest.findIndex((c) => c.type === 'ANMF');
  if (!rest.some((c, i) => c.type === 'ANIM' && c.size >= 6 && i < firstFrame)) return null;
  const frames = rest.filter((c) => c.type === 'ANMF');
  let durationMs = 0;
  let minFrameMs = Infinity;
  for (const { data, size } of frames) {
    if (size < 16) return null;
    const frameChunks = readChunks(bytes, data + 16, data + size);
    const image = frameChunks && inspectEncodedImage(bytes, frameChunks);
    if (!image) return null;
    // Frames may cover only part of the canvas; offsets are stored halved.
    const x = u24(bytes, data) * 2;
    const y = u24(bytes, data + 3) * 2;
    const width = u24(bytes, data + 6) + 1;
    const height = u24(bytes, data + 9) + 1;
    if (image.width !== width || image.height !== height) return null;
    if (x + width > canvas.width || y + height > canvas.height) return null;
    const frameMs = u24(bytes, data + 12);
    durationMs += frameMs;
    minFrameMs = Math.min(minFrameMs, frameMs);
  }
  return { ...canvas, animated: true, durationMs, minFrameMs };
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

export function inspectPNG(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 24 || !PNG_SIGNATURE.every((v, i) => bytes[i] === v)) return null;
  if (tag(bytes, 12) !== 'IHDR') return null;
  const be32 = (o: number) => ((bytes[o] << 24) | (bytes[o + 1] << 16) | (bytes[o + 2] << 8) | bytes[o + 3]) >>> 0;
  // Each chunk is a length, a type, the data and a CRC; a whole file ends at IEND.
  let offset = PNG_SIGNATURE.length;
  let hasImageData = false;
  while (offset + 12 <= bytes.length) {
    const length = be32(offset);
    const type = tag(bytes, offset + 4);
    const next = offset + 12 + length;
    if (next > bytes.length) return null;
    if (type === 'IEND') return hasImageData ? { width: be32(16), height: be32(20) } : null;
    if (type === 'IDAT' && length > 0) hasImageData = true;
    offset = next;
  }
  return null;
}

async function readBounded(response: FetchResponseLike, maxBytes: number): Promise<Uint8Array> {
  const tooLarge = () => new StickerPackError('invalid_pack', `file exceeds ${maxBytes} bytes`);
  // Content-Length of an encoded body counts other bytes than the ones read.
  const isEncoded = !!response.headers.get('content-encoding');
  const declared = isEncoded ? NaN : Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) throw tooLarge();
  // On Android a dropped connection can end the body early without an error.
  const checkComplete = (length: number) => {
    if (length < declared) {
      throw new StickerPackError('download_failed', `got ${length} of ${declared} bytes`);
    }
  };

  const reader = response.body?.getReader();
  if (!reader) {
    const buffer = await response.arrayBuffer();
    if (buffer.byteLength > maxBytes) throw tooLarge();
    checkComplete(buffer.byteLength);
    return new Uint8Array(buffer);
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.length;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw tooLarge();
    }
    chunks.push(value);
  }
  checkComplete(total);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.length;
  }
  return out;
}

async function fetchBytes(
  url: string,
  maxBytes: number,
  fetchFn: FetchLike,
  outerSignal?: AbortSignal,
): Promise<{ bytes: Uint8Array; finalUrl: string }> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, TIMEOUT_MS);
  const onOuterAbort = () => controller.abort();
  outerSignal?.addEventListener('abort', onOuterAbort);
  // expo/fetch can leave a body read pending forever after an abort,
  // so waiting on the fetch alone would keep the whole request hanging.
  const aborted = new Promise<never>((_, reject) => {
    controller.signal.addEventListener('abort', () => {
      reject(new StickerPackError('download_failed', 'request aborted'));
    });
  });
  const load = async () => {
    const response = await fetchFn(url, { signal: controller.signal });
    if (!response.ok) throw new StickerPackError('download_failed', `HTTP ${response.status}`);
    // An empty url means the final host is unknown, so fail closed.
    if (!isAllowedStickerURL(response.url)) {
      throw new StickerPackError('download_failed', 'redirected to a disallowed URL');
    }
    return { bytes: await readBounded(response, maxBytes), finalUrl: response.url };
  };
  try {
    if (outerSignal?.aborted) controller.abort();
    return await Promise.race([load(), aborted]);
  } catch (error) {
    // Stops a body nobody will read, e.g. after a redirect to another host.
    controller.abort();
    if (timedOut) throw new StickerPackError('download_failed', `timed out after ${TIMEOUT_MS} ms`);
    if (error instanceof StickerPackError) throw error;
    throw new StickerPackError('download_failed', error instanceof Error ? error.message : String(error));
  } finally {
    clearTimeout(timer);
    outerSignal?.removeEventListener('abort', onOuterAbort);
  }
}

function validateSticker(bytes: Uint8Array, animated: boolean, index: number): void {
  const info = inspectWebP(bytes);
  if (!info) invalid(`sticker ${index} is not a valid WebP`);
  if (info.width !== STICKER_SIZE || info.height !== STICKER_SIZE) {
    invalid(`sticker ${index} must be ${STICKER_SIZE}x${STICKER_SIZE}`);
  }
  if (info.animated !== animated) invalid(`sticker ${index} animation does not match the pack`);
  if (animated && (info.durationMs > MAX_DURATION_MS || info.minFrameMs < MIN_FRAME_MS)) {
    invalid(`sticker ${index} animation timing is out of range`);
  }
}

export async function downloadPack(
  manifestUrl: string,
  fetchFn: FetchLike,
  onManifest?: (pack: ParsedStickerPack) => void,
): Promise<DownloadedPack> {
  if (!isAllowedStickerURL(manifestUrl)) invalid('manifest URL is not allowed');

  const manifest = await fetchBytes(manifestUrl, MANIFEST_MAX_BYTES, fetchFn);
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder().decode(manifest.bytes));
  } catch {
    invalid('manifest is not valid JSON');
  }
  // Relative assets belong next to the manifest that was actually served.
  const pack = parseManifest(raw, manifest.finalUrl);
  onManifest?.(pack);
  const stickerMax = pack.animated ? ANIMATED_MAX_BYTES : STATIC_MAX_BYTES;

  const jobs = [
    { url: pack.tray, max: TRAY_MAX_BYTES },
    ...pack.stickers.map((s) => ({ url: s.url, max: stickerMax })),
  ];
  const results: Uint8Array[] = new Array(jobs.length);
  const abort = new AbortController();
  let cause: unknown;
  let next = 0;
  const worker = async () => {
    while (next < jobs.length && !abort.signal.aborted) {
      const i = next++;
      try {
        const { bytes } = await fetchBytes(jobs[i].url, jobs[i].max, fetchFn, abort.signal);
        results[i] = bytes;
      } catch (error) {
        // Later failures may only be siblings stopped by this abort.
        if (!abort.signal.aborted) cause = error;
        abort.abort();
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, jobs.length) }, worker));
  if (abort.signal.aborted) throw cause;

  const [tray, ...stickers] = results;
  const trayInfo = inspectPNG(tray);
  if (!trayInfo || trayInfo.width !== TRAY_SIZE || trayInfo.height !== TRAY_SIZE) {
    invalid(`tray must be a ${TRAY_SIZE}x${TRAY_SIZE} PNG`);
  }
  stickers.forEach((bytes, i) => validateSticker(bytes, pack.animated, i));
  return { pack, tray, stickers };
}

export function getStoreLinks(identifier: string): { ios: string; android: string } {
  const ct = identifier.replace(/[^\w-]/g, '_').slice(0, 40);
  const referrer = encodeURIComponent(`utm_source=whatsapp&utm_medium=sticker&utm_campaign=${identifier}`);
  return {
    ios: `https://apps.apple.com/app/id6757783481?pt=128517088&ct=${ct}&mt=8`,
    android: `https://play.google.com/store/apps/details?id=land.liker.book3app&referrer=${referrer}`,
  };
}

export function toNativeStickerPack(downloaded: DownloadedPack, directory: string): NativeStickerPack {
  const { tray: _tray, stickers, ...metadata } = downloaded.pack;
  const links = getStoreLinks(metadata.identifier);
  return {
    ...metadata,
    iosStoreLink: links.ios,
    androidStoreLink: links.android,
    directory,
    trayFile: 'tray.png',
    stickers: stickers.map(({ url: _url, ...sticker }, i) => ({ ...sticker, file: `sticker-${i}.webp` })),
  };
}

export interface StickerPackResult {
  type: 'whatsappStickerPackResult';
  requestId: string;
  status: SendStickerPackResult | 'error';
  code?: StickerPackErrorCode;
  message?: string;
}

export interface AddPackDeps {
  isInstalled(): Promise<boolean>;
  download(manifestUrl: string, onManifest: (pack: ParsedStickerPack) => void): Promise<DownloadedPack>;
  /** Writes the files to disk for the native module to read. */
  stage(downloaded: DownloadedPack): Promise<NativeStickerPack>;
  send(pack: NativeStickerPack): Promise<SendStickerPackResult>;
  /** Removes whatever `stage` wrote; runs even when it never did. */
  cleanup(): Promise<void>;
  track(event: string, properties: Record<string, string | null>): void;
}

const NATIVE_ERROR_CODES = new Map<unknown, StickerPackErrorCode>([
  ['ERR_WHATSAPP_NOT_INSTALLED', 'whatsapp_not_installed'],
  ['ERR_INVALID_PACK', 'invalid_pack'],
  ['ERR_BUSY', 'busy'],
  ['ERR_UNAVAILABLE', 'unsupported'],
]);

function toErrorCode(error: unknown): StickerPackErrorCode {
  if (error instanceof StickerPackError) return error.code;
  return NATIVE_ERROR_CODES.get((error as { code?: unknown } | null | undefined)?.code) ?? 'unknown';
}

let isAddingPack = false;

// Never rejects: the web page waits for exactly one result per request.
export async function runAddPack(
  msg: Record<string, unknown>,
  deps: AddPackDeps,
): Promise<StickerPackResult> {
  let packId: string | null = null;
  let result: Omit<StickerPackResult, 'type' | 'requestId'>;
  const ownsSlot = !isAddingPack;
  try {
    if (!ownsSlot) throw new StickerPackError('busy', 'another sticker pack is being added');
    isAddingPack = true;
    const { manifestUrl } = msg;
    if (typeof manifestUrl !== 'string' || !isAllowedStickerURL(manifestUrl)) {
      invalid('manifestUrl is missing or not allowed');
    }
    if (!(await deps.isInstalled())) throw new StickerPackError('whatsapp_not_installed');
    const downloaded = await deps.download(manifestUrl, (pack) => {
      packId = pack.identifier;
    });
    result = { status: await deps.send(await deps.stage(downloaded)) };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    result = { status: 'error', code: toErrorCode(error), message };
  }
  if (ownsSlot) {
    try {
      await deps.cleanup();
    } catch (error) {
      console.warn('[whatsapp-stickers] cleanup failed', error);
    }
    isAddingPack = false;
  }
  try {
    deps.track('whatsapp_sticker_pack_result', {
      pack_id: packId,
      status: result.status,
      code: result.code ?? null,
    });
  } catch (error) {
    console.warn('[whatsapp-stickers] track failed', error);
  }
  return {
    type: 'whatsappStickerPackResult',
    requestId: typeof msg.requestId === 'string' ? msg.requestId : '',
    ...result,
  };
}

export interface AppStateSource {
  readonly currentState: string | null | undefined;
  addEventListener(type: 'change', listener: (state: string) => void): { remove(): void };
}

const HANDOFF_SETTLE_MS = 1000;

// Injected JS can be dropped while the app is suspended, so hold the result until it is active.
// iOS open() may settle while the app is still 'active' but about to resign: let that show first.
// No wait for a full round trip, since side by side with WhatsApp the app may never leave 'active'.
export function deliverWhenActive(
  result: StickerPackResult,
  send: (result: StickerPackResult) => void,
  appState: AppStateSource,
): void {
  const deliver = () => {
    if (appState.currentState !== 'background' && appState.currentState !== 'inactive') {
      send(result);
      return;
    }
    let isSent = false;
    const subscription = appState.addEventListener('change', (state) => {
      if (state !== 'active' || isSent) return;
      isSent = true;
      subscription.remove();
      send(result);
    });
  };
  if (result.status === 'handedOff') setTimeout(deliver, HANDOFF_SETTLE_MS);
  else deliver();
}
