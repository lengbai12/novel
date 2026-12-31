// IndexedDB storage. One object store per table; compound keys are array keyPaths.
// Export writes one JSON object: {storeName: [record, ...]}. Import replaces all stores.
import {isScanBaseKey} from './scan-keys.js';

export const STORES = {
  books: {keyPath: 'id', indexes: ['digest']},
  chapters: {keyPath: ['book_id', 'number']},
  memories: {keyPath: ['book_id', 'start', 'end', 'level']},
  branches: {keyPath: 'id', indexes: ['book_id']},
  branch_chapters: {keyPath: ['branch_id', 'number']},
  branch_memories: {keyPath: ['branch_id', 'start', 'end', 'level']},
  configured_memory_views: {keyPath: ['identity', 'owner', 'through', 'branch']},
  summary_cache: {keyPath: 'digest'},
};

const NAMES = Object.keys(STORES);
let dbPromise = null;

function openDb() {
  dbPromise ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('novel-if');
    request.onupgradeneeded = () => {
      const db = request.result;
      for (const [name, {keyPath, indexes = []}] of Object.entries(STORES)) {
        const store = db.createObjectStore(name, {keyPath});
        for (const index of indexes) store.createIndex(index, index);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return dbPromise;
}

// Wrap an IDBRequest in a promise.
export function req(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

// Run fn inside one transaction over the named stores. fn receives {name: IDBObjectStore}
// and may await req() calls. Resolves with fn's result after the transaction commits.
export async function transact(names, mode, fn) {
  const db = await openDb();
  const tx = db.transaction(names, mode);
  const stores = Object.fromEntries(names.map(name => [name, tx.objectStore(name)]));
  const committed = new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('transaction aborted'));
  });
  committed.catch(() => {});
  let result;
  try {
    result = await fn(stores);
  } catch (error) {
    tx.abort();
    throw error;
  }
  await committed;
  return result;
}

export async function exportData() {
  const data = await transact(NAMES, 'readonly', async stores => {
    const out = {};
    for (const name of NAMES) out[name] = await req(stores[name].getAll());
    return out;
  });
  const counts = Object.fromEntries(NAMES.map(name => [name, data[name].length]));
  return JSON.stringify({
    ...data,
    _meta: {
      schema_version: 2,
      app: 'novel-if-workbench',
      exported_at: new Date().toISOString(),
      counts,
    },
  });
}

const SCHEMA_VERSION = 2;

function parseBackup(text) {
  let data;
  try { data = JSON.parse(text); } catch { throw new Error('导入文件不是有效的 JSON。'); }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('导入文件格式无效。');
  const missing = NAMES.filter(name => !Array.isArray(data[name]));
  if (missing.length) {
    throw new Error(`导入文件缺少数据表：${missing.join('、')}（可能不是本工作台导出的备份）。`);
  }
  const required = {
    books: {id: 'string', title: 'string'},
    chapters: {book_id: 'string', number: 'number', text: 'string'},
    memories: {book_id: 'string', start: 'number', end: 'number', level: 'number', text: 'string'},
    branches: {id: 'string', book_id: 'string', title: 'string'},
    branch_chapters: {branch_id: 'string', number: 'number', text: 'string'},
    branch_memories: {branch_id: 'string', start: 'number', end: 'number', level: 'number', text: 'string'},
    configured_memory_views: {identity: 'string', owner: 'string', through: 'number', branch: 'number'},
    summary_cache: {digest: 'string', text: 'string'},
  };
  for (const name of NAMES) {
    for (const [index, record] of data[name].entries()) {
      if (!record || typeof record !== 'object' || Array.isArray(record)) {
        throw new Error(`导入文件的 ${name} 表第 ${index + 1} 条记录格式无效。`);
      }
      for (const [field, type] of Object.entries(required[name] || {})) {
        const value = record[field];
        const ok = type === 'number' ? Number.isFinite(value) : typeof value === type;
        if (!ok) throw new Error(`导入文件的 ${name} 表第 ${index + 1} 条记录缺少有效的 ${field} 字段。`);
      }
      if ((name === 'chapters' || name === 'branch_chapters') && !Number.isInteger(record.number)) {
        throw new Error(`导入文件的 ${name} 表第 ${index + 1} 条记录章号无效。`);
      }
      if (name === 'memories' || name === 'branch_memories') {
        if (![record.start, record.end, record.level].every(Number.isInteger) || record.start < 1 || record.end < record.start || record.level < 0) {
          throw new Error(`导入文件的 ${name} 表第 ${index + 1} 条记录范围无效。`);
        }
      }
    }
    const keyPath = STORES[name].keyPath;
    const seen = new Set();
    for (const [index, record] of data[name].entries()) {
      const parts = Array.isArray(keyPath) ? keyPath.map(field => record[field]) : [record[keyPath]];
      const key = JSON.stringify(parts);
      if (seen.has(key)) throw new Error(`导入文件的 ${name} 表存在重复主键（第 ${index + 1} 条）。`);
      seen.add(key);
    }
  }
  const rawMeta = data._meta;
  const meta = rawMeta && typeof rawMeta === 'object' && !Array.isArray(rawMeta) ? rawMeta : null;
  const warnings = [];
  if (meta && Number(meta.schema_version) > SCHEMA_VERSION) {
    throw new Error('备份文件来自更新版本的工作台，请先升级页面后再恢复。');
  }
  if (meta?.counts && typeof meta.counts === 'object' && !Array.isArray(meta.counts)) {
    for (const name of NAMES) {
      const declared = meta.counts[name];
      if (typeof declared === 'number' && declared !== data[name].length) {
        warnings.push(`${name} 表声明 ${declared} 条，实际 ${data[name].length} 条`);
      }
    }
  }
  if (rawMeta && !meta) warnings.push('备份元信息格式异常，已忽略元信息');
  const summary = {
    exported_at: typeof meta?.exported_at === 'string' ? meta.exported_at : '',
    schema_version: Number.isInteger(meta?.schema_version) ? meta.schema_version : null,
    books: data.books.length,
    chapters: data.chapters.length,
    branches: data.branches.length,
    branch_chapters: data.branch_chapters.length,
    scan_records: data.summary_cache.filter(row => isScanBaseKey(row.digest)).length,
    scan_cache_rows: data.summary_cache.filter(row => typeof row.digest === 'string' && row.digest.startsWith('original-scan-v1:')).length,
    warnings,
  };
  return {data, summary};
}

// 供界面导入前预览；返回摘要与警告，不暴露整库数据。
export function inspectBackup(text) {
  return parseBackup(text).summary;
}

// Replaces every store. The file must contain every store name.
export async function importData(text) {
  const {data} = parseBackup(text);
  await transact(NAMES, 'readwrite', stores => {
    for (const name of NAMES) {
      stores[name].clear();
      for (const record of data[name]) stores[name].put(record);
    }
  });
}
