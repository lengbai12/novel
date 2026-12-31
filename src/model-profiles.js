// Local multi-profile model storage. Keys stay in this origin's localStorage and
// are never included in the novel data export. `qilu.model` remains a mirror of
// the active profile for compatibility with older pages and credentials checks.

export const MODEL_PROFILES_KEY = 'qilu.models';
export const ACTIVE_MODEL_KEY = 'qilu.model';

export const DEFAULT_MODEL = {
  provider: 'deepseek',
  api_url: 'https://api.deepseek.com',
  model: 'deepseek-flash',
  reasoning_effort: 'medium',
  api_key: '',
};

const FIELDS = ['provider', 'api_url', 'model', 'reasoning_effort', 'api_key'];

export function modelProfileId() {
  return 'model-' + Date.now().toString(36) + '-' +
    Math.random().toString(36).slice(2, 8);
}

function stringField(value, fallback = '') {
  return typeof value === 'string' ? value.trim() : fallback;
}

export function serviceLabel(profile) {
  const source = profile || {};
  let host = '';
  let hostname = '';
  let protocol = '';
  try {
    const parsed = new URL(String(source.api_url || ''));
    host = parsed.host;
    hostname = parsed.hostname.replace(/^\[(.*)\]$/, '$1');
    protocol = parsed.protocol;
  } catch { host = ''; hostname = ''; protocol = ''; }
  const provider = source.provider || '';
  const https = protocol === 'https:';
  const loopback = /^(?:127\.0\.0\.1|localhost)(?::\d+)?$/.test(host) || hostname === '::1';
  const loopbackHost = host.replace(/^\[::1\]/, '::1');
  if (provider === 'deepseek' && hostname === 'api.deepseek.com') return https ? 'DeepSeek 官方' : 'DeepSeek 官方（HTTP 明文）';
  if (provider === 'siliconflow' && /^(?:api\.)?siliconflow\.(?:cn|com)$/i.test(hostname)) return https ? 'SiliconFlow' : 'SiliconFlow（HTTP 明文）';
  if (provider === 'llama') return loopback ? '本地模型' : (host ? `llama.cpp（${host}）` : 'llama.cpp');
  if (provider === 'deepseek' && /^(?:127\.0\.0\.1|localhost):8790$/.test(host)) return 'OpenCode Go（本机转发）';
  if (provider === 'deepseek' && loopback) return `本机转发（${host}）`;
  if (provider === 'openai' && /(?:^|\.)openai\.com$/i.test(hostname)) return https && !host.includes(':') ? 'OpenAI 官方' : (https ? `OpenAI 官方（${host}）` : 'OpenAI 官方（HTTP 明文）');
  if (provider === 'openai') return host ? `OpenAI 兼容（${host}）` : 'OpenAI 兼容';
  return host ? `${provider || '模型'}（${host}）` : (provider || '模型');
}

export function defaultProfileName(profile) {
  const service = serviceLabel(profile);
  const model = profile?.model || '未指定模型';
  return `${service} · ${model}`;
}

export function profileOptionLabel(profile, active = false) {
  const service = serviceLabel(profile);
  const name = profile?.name || defaultProfileName(profile);
  const base = name.includes(service) ? name : `${name}（${service}）`;
  const model = profile?.model || '';
  const withModel = !model || base.endsWith(` · ${model}`) ? base : `${base} · ${model}`;
  return withModel + (active ? '（当前）' : '');
}

export function normalizeProfile(raw, fallback = DEFAULT_MODEL, id = null) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const pick = (key, alt, fallbackValue) => {
    const value = source[key] ?? (alt ? source[alt] : undefined);
    return typeof value === 'string' && value.trim() ? value.trim() : fallbackValue;
  };
  const provider = pick('provider', 'type', fallback.provider || DEFAULT_MODEL.provider);
  const rawUrl = source.api_url ?? source.base_url ?? source.url;
  const explicitUrl = typeof rawUrl === 'string' && rawUrl.trim() ? rawUrl.trim() : '';
  const api_key = pick('api_key', 'key', typeof source.apiKey === 'string' ? source.apiKey.trim() : '');
  // 有 Key 但没有有效 URL 时不能默认绑定到 DeepSeek 官方地址，否则可能把别家的 Key 发错地方。
  const api_url = explicitUrl || (api_key ? '' : (fallback.api_url || DEFAULT_MODEL.api_url));
  const model = pick('model', 'model_id', fallback.model || DEFAULT_MODEL.model);
  const reasoning_effort = pick('reasoning_effort', 'effort', fallback.reasoning_effort || DEFAULT_MODEL.reasoning_effort);
  const profile = {
    id: stringField(source.id) || id || modelProfileId(),
    name: pick('name', 'label', source.id ? defaultProfileName({provider, api_url, model}) : source.label || ''),
    provider, api_url, model, reasoning_effort, api_key,
  };
  // 旧版本迁移时生成的“当前配置 · 模型”不含服务商，重新加载时补齐服务商/模型名称。
  if (!profile.name || /^当前配置 · /.test(profile.name) || profile.name === '默认配置') {
    profile.name = defaultProfileName(profile);
  }
  return profile;
}

export function activeProfile(store) {
  if (!store || !Array.isArray(store.profiles) || !store.profiles.length) {
    return normalizeProfile({...DEFAULT_MODEL, id: 'default', name: '默认配置'}, DEFAULT_MODEL, 'default');
  }
  return store.profiles.find(profile => profile.id === store.active_id) || store.profiles[0];
}

export function profileToModel(profile) {
  const source = profile || DEFAULT_MODEL;
  const result = {};
  for (const field of FIELDS) result[field] = typeof source[field] === 'string' ? source[field] : (DEFAULT_MODEL[field] ?? '');
  return result;
}

function defaultStorage() {
  try { return globalThis.localStorage ?? null; } catch { return null; }
}

export function loadModelStore(storage = defaultStorage()) {
  let saved = null;
  try { saved = JSON.parse(storage?.getItem(MODEL_PROFILES_KEY) || 'null'); } catch { saved = null; }
  if (saved && Array.isArray(saved.profiles) && saved.profiles.length) {
    const profiles = saved.profiles.map(profile => normalizeProfile(profile));
    const active = profiles.some(profile => profile.id === saved.active_id) ? saved.active_id : profiles[0].id;
    return {profiles, active_id: active};
  }
  let legacy = null;
  try { legacy = JSON.parse(storage?.getItem(ACTIVE_MODEL_KEY) || 'null'); } catch { legacy = null; }
  if (legacy && typeof legacy === 'object') {
    const profile = normalizeProfile({...legacy}, DEFAULT_MODEL, 'default');
    return {profiles: [profile], active_id: profile.id};
  }
  const profile = normalizeProfile({...DEFAULT_MODEL}, DEFAULT_MODEL, 'default');
  return {profiles: [profile], active_id: profile.id};
}

export function saveModelStore(store, storage = defaultStorage()) {
  const profiles = (store?.profiles || []).map(profile => normalizeProfile(profile));
  const active = activeProfile({profiles, active_id: store?.active_id});
  const normalized = {profiles, active_id: active.id};
  let previousProfiles = null;
  let previousMirror = null;
  try {
    if (!storage) throw new Error('storage unavailable');
    previousProfiles = storage.getItem(MODEL_PROFILES_KEY);
    previousMirror = storage.getItem(ACTIVE_MODEL_KEY);
    storage.setItem(MODEL_PROFILES_KEY, JSON.stringify(normalized));
    try {
      storage.setItem(ACTIVE_MODEL_KEY, JSON.stringify(profileToModel(active)));
    } catch (error) {
      try {
        if (previousProfiles === null) storage.removeItem(MODEL_PROFILES_KEY);
        else storage.setItem(MODEL_PROFILES_KEY, previousProfiles);
        if (previousMirror === null) storage.removeItem(ACTIVE_MODEL_KEY);
        else storage.setItem(ACTIVE_MODEL_KEY, previousMirror);
      } catch {}
      throw error;
    }
    return {store: normalized, ok: true, error: ''};
  } catch (error) {
    return {store: normalized, ok: false,
      error: error?.name === 'QuotaExceededError' ? '本地存储空间不足，配置和 Key 未保存。' : '本地存储不可用，配置和 Key 未保存。'};
  }
}

export function persistModelStore(store, storage = defaultStorage()) {
  return saveModelStore(store, storage).store;
}

export function createProfile(raw, fallback = DEFAULT_MODEL, id = null) {
  return normalizeProfile(raw, fallback, id);
}

export function upsertProfile(store, profile, activate = true) {
  const normalized = normalizeProfile(profile);
  const profiles = [...(store?.profiles || [])];
  const index = profiles.findIndex(item => item.id === normalized.id);
  if (index >= 0) profiles[index] = normalized;
  else profiles.push(normalized);
  return {profiles, active_id: activate ? normalized.id : (store?.active_id || normalized.id)};
}

export function removeProfile(store, id) {
  const profiles = (store?.profiles || []).filter(profile => profile.id !== id);
  if (!profiles.length) throw new Error('至少保留一个模型配置。');
  const active_id = store.active_id === id ? profiles[0].id : store.active_id;
  return {profiles, active_id};
}

// Accepts our JSON profile backup, a single profile object, a plain API key file
// (a single key or `name=key` lines), or a JSON array of profiles.
export function parseModelImport(text, fallback = DEFAULT_MODEL) {
  const raw = String(text ?? '').trim();
  if (!raw) throw new Error('导入文件为空。');
  let parsed;
  let jsonOk = true;
  try { parsed = JSON.parse(raw); }
  catch {
    jsonOk = false;
    if (/^[[{]/.test(raw)) throw new Error('导入文件的 JSON 格式无效。');
    parsed = null;
  }
  if (jsonOk && parsed === null) throw new Error('导入文件格式无效。');
  if (jsonOk) {
    let items;
    if (Array.isArray(parsed)) items = parsed;
    else if (parsed && Array.isArray(parsed.profiles)) items = parsed.profiles;
    else if (parsed && typeof parsed === 'object') items = [parsed];
    else throw new Error('导入文件格式无效。');
    if (!items.length) throw new Error('导入文件没有模型配置。');
    if (items.some(item => !item || typeof item !== 'object' || Array.isArray(item))) {
      throw new Error('导入文件的配置列表里有无效条目。');
    }
    // 导入的配置一律分配新 id，避免与已有配置冲突时静默覆盖现有 Key。
    return items.map((item, index) => normalizeProfile({
      ...item,
      id: modelProfileId(),
      name: item?.name || item?.label || `导入配置 ${index + 1}`,
    }, fallback));
  }
  // Plain text: one API key, or lines of `配置名称=API Key`.
  const lines = raw.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (lines.length === 1 && !/\s/.test(lines[0])
    && (!lines[0].includes('=') || /^[^=]+={1,2}$/.test(lines[0]))) {
    return [normalizeProfile({...fallback, api_key: lines[0], id: modelProfileId(),
      name: `导入 Key · ${fallback.model || '模型'}`}, fallback)];
  }
  const profiles = [];
  for (const line of lines) {
    if (line.startsWith('#')) continue;
    const split = line.indexOf('=');
    if (split <= 0) throw new Error('无法识别导入文件：请使用 JSON 配置，或纯文本 API Key / 名称=Key。');
    const name = line.slice(0, split).trim();
    const key = line.slice(split + 1).trim();
    if (!key) throw new Error('导入文件中的 API Key 为空。');
    profiles.push(normalizeProfile({...fallback, api_key: key, id: modelProfileId(),
      name: name || `导入 Key · ${fallback.model || '模型'}`}, fallback));
  }
  if (!profiles.length) throw new Error('导入文件没有可用的 API Key。');
  return profiles;
}
