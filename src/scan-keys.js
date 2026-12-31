// 原书初筛在 summary_cache 中的 key 约定：base 元数据 + 按段事件 / 按复核组 / 报告分片。
// 仅用 key 后缀分片，不新增 object store，避免已有 IndexedDB 缺少升级。
export const SCAN_PREFIX = 'original-scan-v1:';

export function baseKey(bookId, hash) {
  return `${SCAN_PREFIX}${bookId}:${hash}`;
}

export function eventKey(key, passage) {
  return `${key}:e:${passage}`;
}

export function reviewKey(key, targetId) {
  return `${key}:r:${targetId}`;
}

export function reportKey(key) {
  return `${key}:report`;
}

export function scanRange(key) {
  return IDBKeyRange.bound(key, `${key}:\uffff`);
}

export function isScanKey(digest) {
  return typeof digest === 'string' && digest.startsWith(SCAN_PREFIX);
}

export function isScanBaseKey(digest) {
  if (!isScanKey(digest)) return false;
  const suffix = digest.slice(SCAN_PREFIX.length);
  return !/:(?:e|r):original-\d+$|:(?:report|marks)$/.test(suffix);
}
