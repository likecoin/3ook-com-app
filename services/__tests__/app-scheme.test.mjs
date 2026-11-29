import assert from 'node:assert/strict';
import test from 'node:test';

import { rewriteAppSchemeURL } from '../app-scheme.ts';

test('rewrites the bare stickers link', () => {
  assert.equal(rewriteAppSchemeURL('com.3ook://stickers'), 'https://3ook.com/stickers');
  assert.equal(rewriteAppSchemeURL('com.3ook://stickers/'), 'https://3ook.com/stickers');
});

test('rewrites a pack link', () => {
  assert.equal(
    rewriteAppSchemeURL('com.3ook://stickers/test'),
    'https://3ook.com/stickers/test'
  );
  assert.equal(
    rewriteAppSchemeURL('com.3ook://stickers/q-agent_1.v2/'),
    'https://3ook.com/stickers/q-agent_1.v2'
  );
});

test('keeps the query string', () => {
  assert.equal(
    rewriteAppSchemeURL('com.3ook://stickers?utm_source=a&b=c'),
    'https://3ook.com/stickers?utm_source=a&b=c'
  );
  assert.equal(
    rewriteAppSchemeURL('com.3ook://stickers/test?x=1'),
    'https://3ook.com/stickers/test?x=1'
  );
});

test('leaves other app scheme links unchanged', () => {
  for (const url of [
    'com.3ook://store/x',
    'com.3ook://stickersx',
    'com.3ook://stickers/a/b',
    'com.3ook://stickers/a b',
    'com.3ook://stickers/test#frag',
    `com.3ook://stickers/${'a'.repeat(129)}`,
  ]) {
    assert.equal(rewriteAppSchemeURL(url), url, url);
  }
});

test('leaves dot-segment ids unchanged', () => {
  for (const url of [
    'com.3ook://stickers/.',
    'com.3ook://stickers/..',
    'com.3ook://stickers/../store',
    'com.3ook://stickers/..?x=1',
  ]) {
    assert.equal(rewriteAppSchemeURL(url), url, url);
  }
});

test('accepts the longest id', () => {
  const id = 'a'.repeat(128);
  assert.equal(
    rewriteAppSchemeURL(`com.3ook://stickers/${id}`),
    `https://3ook.com/stickers/${id}`
  );
});

test('leaves https and other urls unchanged', () => {
  for (const url of [
    'https://3ook.com/stickers/test',
    'https://3ook.com/',
    'com.3ook://',
    '',
  ]) {
    assert.equal(rewriteAppSchemeURL(url), url, url);
  }
});
