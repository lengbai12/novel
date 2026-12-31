import test from 'node:test';
import assert from 'node:assert/strict';
import {importData, inspectBackup, STORES} from '../src/store.js';

const emptyBackup = () => Object.fromEntries(Object.keys(STORES).map(name => [name, []]));

test('导入数据对无效 JSON 和缺少数据表给出明确中文错误', async () => {
  await assert.rejects(() => importData('{'), /不是有效的 JSON/);
  await assert.rejects(() => importData('[]'), /格式无效/);
  await assert.rejects(() => importData('{"books":[]}'), /缺少数据表/);
});

test('备份预览兼容旧文件并校验元信息、计数和记录', () => {
  const legacy = inspectBackup(JSON.stringify(emptyBackup()));
  assert.equal(legacy.books, 0);
  assert.equal(legacy.exported_at, '');
  assert.deepEqual(legacy.warnings, []);

  const badMeta = {...emptyBackup(), _meta: {exported_at: {}, counts: {books: 'x'}}};
  const parsedBadMeta = inspectBackup(JSON.stringify(badMeta));
  assert.equal(parsedBadMeta.exported_at, '');

  const mismatch = {...emptyBackup(), _meta: {schema_version: 1, counts: {books: 2}}};
  assert.match(inspectBackup(JSON.stringify(mismatch)).warnings.join(''), /books 表声明 2 条/);

  const future = {...emptyBackup(), _meta: {schema_version: 99}};
  assert.throws(() => inspectBackup(JSON.stringify(future)), /更新版本/);

  const invalidRecord = {...emptyBackup(), books: [null]};
  assert.throws(() => inspectBackup(JSON.stringify(invalidRecord)), /格式无效/);
});


test('初筛分片备份只把 base 行计为初筛记录，并保留缓存行数统计', () => {
  const data = {...emptyBackup(), summary_cache: [
    {digest: 'original-scan-v1:book1:hash', text: '{}'},
    {digest: 'original-scan-v1:book1:hash:e:original-1', text: '[]'},
    {digest: 'original-scan-v1:book1:hash:e:original-2', text: '[]'},
    {digest: 'original-scan-v1:book1:hash:r:original-3', text: '{}'},
    {digest: 'original-scan-v1:book1:hash:report', text: '{}'},
    {digest: 'original-scan-v1:book2:other', text: '{}'},
  ]};
  const summary = inspectBackup(JSON.stringify(data));
  assert.equal(summary.scan_records, 2);
  assert.equal(summary.scan_cache_rows, 6);
  const legacy = inspectBackup(JSON.stringify({...emptyBackup(), summary_cache: [
    {digest: 'original-scan-v1:book1:hash', text: '{"version":1}'},
  ]}));
  assert.equal(legacy.scan_records, 1);
});
