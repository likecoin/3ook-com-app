import assert from 'node:assert/strict';
import test from 'node:test';

const originalWarn = console.warn;
console.warn = () => {};
const { default: config } = await import('../../app.config.ts');
console.warn = originalWarn;

const appLinkFilter = config.android.intentFilters.find((filter) => filter.autoVerify);
const appLinkData = appLinkFilter.data;

// Mirrors IntentFilter.matchData for the attributes in use: the query string never takes part.
function isClaimedByApp(url) {
  const { protocol, hostname, pathname } = new URL(url);
  return appLinkData.some(
    (data) =>
      `${data.scheme}:` === protocol &&
      data.host === hostname &&
      (data.path !== undefined ? pathname === data.path : pathname.startsWith(data.pathPrefix))
  );
}

test('only uses literal path and pathPrefix entries', () => {
  for (const data of appLinkData) {
    const pathKey = data.path !== undefined ? 'path' : 'pathPrefix';
    assert.deepEqual(Object.keys(data).sort(), ['host', pathKey, 'scheme']);
  }
});

test('leaves bookstore and checkout pages to the browser', () => {
  for (const path of [
    '/store',
    '/store/',
    '/store/0x1234abcd?coupon=ABC',
    '/store/0x1234abcd/1',
    '/store/claim?coupon=ABC',
    '/store/@publisher',
    '/s',
    '/s/abc',
    '/checkout',
    '/checkout?app=1',
    '/plus/checkout',
    '/plus/checkout?period=yearly',
    '/gift',
    '/gift/plus/claim',
    '/en/store/0x1234abcd',
    '/en/checkout',
    '/en/plus/checkout',
    '/en/gift/plus/claim',
  ]) {
    assert.equal(isClaimedByApp(`https://3ook.com${path}`), false, path);
  }
});

test('opens every other page in the app', () => {
  for (const path of [
    '/',
    '/?app=1',
    '/library',
    '/library/0x1234abcd',
    '/l/abc',
    '/reader/epub?nft_class_id=0x1234abcd',
    '/shelf',
    '/shelf/0x1234abcd',
    '/account',
    '/account/deposit',
    '/plus',
    '/plus/',
    '/plus/success',
    '/settings/connect/return',
    '/shared/claim',
    '/stickers/q-agent',
    '/about',
    '/en',
    '/en/',
    '/en/library',
    '/en/plus',
    '/en/shelf',
  ]) {
    assert.equal(isClaimedByApp(`https://3ook.com${path}`), true, path);
  }
});

test('ignores other hosts', () => {
  assert.equal(isClaimedByApp('https://publish.3ook.com/'), false);
});
