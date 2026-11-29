import type { BridgeHandlerMap, SendToWebView } from './bridge-dispatcher';

export function isWhatsAppStickersAvailable(): boolean;

export function getWhatsAppStickerHandlers(send: SendToWebView): BridgeHandlerMap;
