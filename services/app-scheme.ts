const STICKERS_URL = /^com\.3ook:\/\/stickers(?:\/([A-Za-z0-9_.-]{1,128}))?\/?(\?[^#]*)?$/;

// Maps com.3ook://stickers[/id][?query] to its web page so the WebView opens
// it. "." and ".." stay untouched: URL normalisation would resolve
// stickers/.. to the site root.
export function rewriteAppSchemeURL(url: string): string {
  const match = STICKERS_URL.exec(url);
  if (!match) return url;
  const [, id, query = ''] = match;
  if (id === '.' || id === '..') return url;
  return `https://3ook.com/stickers${id ? `/${id}` : ''}${query}`;
}
