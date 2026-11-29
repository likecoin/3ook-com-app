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
 * Hands a downloaded pack to WhatsApp. Rejects with `ERR_WHATSAPP_NOT_INSTALLED`,
 * `ERR_INVALID_PACK` or `ERR_BUSY`, or `ERR_UNAVAILABLE` without the native module.
 * iOS gives no receipt, so success there is always `handedOff`.
 */
export async function sendStickerPack(
  payload: NativeStickerPack,
): Promise<SendStickerPackResult> {
  if (!NativeModule) {
    throw new UnavailabilityError('WhatsAppStickers', 'sendStickerPack');
  }
  return NativeModule.sendStickerPack(payload);
}
