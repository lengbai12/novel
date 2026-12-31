import test from 'node:test';
import assert from 'node:assert/strict';
import {baseKey, eventKey, isScanBaseKey, isScanKey, reportKey, reviewKey} from '../src/scan-keys.js';

test('初筛 key 分片可区分 base、事件、复核与报告', () => {
  const base = baseKey('book1', 'abc');
  assert.equal(base, 'original-scan-v1:book1:abc');
  assert.equal(eventKey(base, 'original-2'), 'original-scan-v1:book1:abc:e:original-2');
  assert.equal(reviewKey(base, 'original-3'), 'original-scan-v1:book1:abc:r:original-3');
  assert.equal(reportKey(base), 'original-scan-v1:book1:abc:report');
  assert.equal(isScanKey(base), true);
  assert.equal(isScanBaseKey(base), true);
  assert.equal(isScanBaseKey(eventKey(base, 'original-2')), false);
  assert.equal(isScanBaseKey(reviewKey(base, 'original-3')), false);
  assert.equal(isScanBaseKey(reportKey(base)), false);
  assert.equal(isScanKey('other'), false);
  assert.equal(isScanBaseKey('other'), false);
});
