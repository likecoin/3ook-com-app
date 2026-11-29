import type { BridgeHandlerMap, SendToWebView } from './bridge-dispatcher';

export function isWhatsAppStickersAvailable(): boolean {
  return false;
}

export function getWhatsAppStickerHandlers(_send: SendToWebView): BridgeHandlerMap {
  return {};
}
