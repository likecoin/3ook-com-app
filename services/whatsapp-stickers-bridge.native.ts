import { fetch } from 'expo/fetch';
import { Directory, File, Paths } from 'expo-file-system';
import { AppState } from 'react-native';

import {
  isWhatsAppInstalled,
  isWhatsAppStickersSupported,
  sendStickerPack,
} from '../modules/whatsapp-stickers';
import type { NativeStickerPack } from '../modules/whatsapp-stickers';
import { trackEvent } from './analytics';
import type { BridgeHandlerMap, SendToWebView } from './bridge-dispatcher';
import {
  StickerPackError,
  deliverWhenActive,
  downloadPack,
  runAddPack,
  toNativeStickerPack,
} from './whatsapp-stickers-core';
import type { AddPackDeps, DownloadedPack } from './whatsapp-stickers-core';

const STAGING_DIR_NAME = 'whatsapp-stickers';

function removeStaging(): void {
  const root = new Directory(Paths.cache, STAGING_DIR_NAME);
  if (root.exists) root.delete();
}

async function stage(downloaded: DownloadedPack): Promise<NativeStickerPack> {
  // A fresh folder per request, so files left by a failed delete never mix in.
  const token = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  const dir = new Directory(Paths.cache, STAGING_DIR_NAME, token);
  dir.create({ intermediates: true });
  const pack = toNativeStickerPack(downloaded, dir.uri);
  new File(dir, pack.trayFile).write(downloaded.tray);
  pack.stickers.forEach(({ file }, i) => new File(dir, file).write(downloaded.stickers[i]));
  return pack;
}

const deps: AddPackDeps = {
  isInstalled: async () => {
    if (!isWhatsAppStickersSupported()) throw new StickerPackError('unsupported');
    return isWhatsAppInstalled();
  },
  // expo/fetch reports the final URL after redirects on both platforms,
  // which the core's host check depends on. Packs are public, so no cookies.
  download: (manifestUrl, onManifest) => downloadPack(
    manifestUrl,
    (url, init) => fetch(url, { ...init, credentials: 'omit' }),
    onManifest,
  ),
  stage,
  send: sendStickerPack,
  // Both platforms have read the files by the time the send settles,
  // and only one request runs at a time, so the whole folder can go.
  cleanup: async () => removeStaging(),
  track: trackEvent,
};

let hasSweptStaging = false;

export function isWhatsAppStickersAvailable(): boolean {
  return isWhatsAppStickersSupported();
}

export function getWhatsAppStickerHandlers(send: SendToWebView): BridgeHandlerMap {
  // Once per launch, before any request can be running:
  // whatever is there was left by a killed process.
  if (!hasSweptStaging) {
    hasSweptStaging = true;
    try {
      removeStaging();
    } catch (e) {
      console.warn('[whatsapp-stickers] sweep failed', e);
    }
  }
  return {
    addWhatsAppStickerPack: async (msg) => {
      deliverWhenActive(await runAddPack(msg, deps), send, AppState);
    },
  };
}
