import assert from 'node:assert/strict';
import test from 'node:test';

import { shouldHandOffBookstoreNavigation } from '../external-hosts.ts';

test('hands a navigation into the bookstore to the browser', () => {
  assert.equal(shouldHandOffBookstoreNavigation('https://3ook.com/store', 'click'), true);
  assert.equal(shouldHandOffBookstoreNavigation('https://3ook.com/store/0xabc', 'other'), true);
  assert.equal(shouldHandOffBookstoreNavigation('https://3ook.com/zh-Hant/store', 'other'), true);
});

test('keeps a reload of a bookstore page in the app', () => {
  assert.equal(shouldHandOffBookstoreNavigation('https://3ook.com/store', 'reload'), false);
  assert.equal(
    shouldHandOffBookstoreNavigation('https://3ook.com/store/0xabc?app=1', 'reload'),
    false
  );
});

test('never hands off a page outside the bookstore', () => {
  assert.equal(shouldHandOffBookstoreNavigation('https://3ook.com/library', 'click'), false);
  assert.equal(shouldHandOffBookstoreNavigation('https://3ook.com/shelf', 'reload'), false);
  assert.equal(shouldHandOffBookstoreNavigation('https://example.com/store', 'click'), false);
});
