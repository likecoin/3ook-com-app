import { requireOptionalNativeModule, UnavailabilityError } from 'expo-modules-core';

export interface NativeSticker {
  file: string;
  emojis: string[];
  accessibilityText?: string;
}

export interface NativeStickerPack {
  identifier: string;
  name: string;
  publisher: string;
  animated: boolean;
  imageDataVersion: string;
  publisherWebsite?: string;
  privacyPolicyWebsite?: string;
  licenseAgreementWebsite?: string;
  iosStoreLink: string;
  androidStoreLink: string;
  /** file:// URI of the folder holding the tray and sticker files. */
  directory: string;
  trayFile: string;
  stickers: NativeSticker[];
}

export type SendStickerPackResult = 'handedOff' | 'added' | 'cancelled';

interface WhatsAppStickersModule {
  isWhatsAppInstalled(): Promise<boolean>;
  sendStickerPack(payload: NativeStickerPack): Promise<SendStickerPackResult>;
}

const NativeModule = requireOptionalNativeModule<WhatsAppStickersModule>('WhatsAppStickers');

export function isWhatsAppStickersSupported(): boolean {
  return !!NativeModule;
}

export function isWhatsAppInstalled(): Promise<boolean> {
  return NativeModule?.isWhatsAppInstalled() ?? Promise.resolve(false);
}

/**
 * Resolves with `handedOff` on iOS, which gives no receipt, and `added` or `cancelled` on Android.
 * Rejects with `ERR_WHATSAPP_NOT_INSTALLED`, `ERR_INVALID_PACK`, `ERR_BUSY` or `ERR_UNAVAILABLE`;
 * Android also with other `ERR_*` codes, such as when the activity is destroyed or missing.
 */
export async function sendStickerPack(
  payload: NativeStickerPack,
): Promise<SendStickerPackResult> {
  if (!NativeModule) {
    throw new UnavailabilityError('WhatsAppStickers', 'sendStickerPack');
  }
  return NativeModule.sendStickerPack(payload);
}
