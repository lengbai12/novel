import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ACTIVE_MODEL_KEY, MODEL_PROFILES_KEY, activeProfile, loadModelStore, normalizeProfile,
  parseModelImport, persistModelStore, profileOptionLabel, profileToModel, removeProfile,
  saveModelStore, serviceLabel, upsertProfile,
} from '../src/model-profiles.js';

function memoryStorage() {
  const data = new Map();
  return {
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, value),
    removeItem: key => data.delete(key),
  };
}

test('legacy single qilu.model migrates to one profile without losing its key', () => {
  const storage = memoryStorage();
  storage.setItem(ACTIVE_MODEL_KEY, JSON.stringify({
    provider: 'openai', api_url: 'https://old.example/v1', model: 'm1',
    reasoning_effort: 'low', api_key: 'legacy-key',
  }));
  const store = loadModelStore(storage);
  assert.equal(store.profiles.length, 1);
  assert.equal(activeProfile(store).api_key, 'legacy-key');
  assert.equal(activeProfile(store).id, 'default');
  assert.equal(store.active_id, 'default');
});

test('multiple profiles keep separate keys and switching mirrors only the active model', () => {
  const storage = memoryStorage();
  const first = normalizeProfile({id: 'opencode', name: 'OpenCode Go', provider: 'deepseek',
    api_url: 'http://127.0.0.1:8790/v1', model: 'glm', reasoning_effort: 'low', api_key: 'key-one'});
  const second = normalizeProfile({id: 'official', name: 'DeepSeek 官方', provider: 'deepseek',
    api_url: 'https://api.deepseek.com', model: 'deepseek-flash', reasoning_effort: 'medium', api_key: 'key-two'});
  let store = {profiles: [first, second], active_id: first.id};
  store = persistModelStore(store, storage);
  assert.equal(JSON.parse(storage.getItem(ACTIVE_MODEL_KEY)).api_key, 'key-one');
  assert.equal(JSON.parse(storage.getItem(MODEL_PROFILES_KEY)).profiles.length, 2);
  const switched = persistModelStore(upsertProfile(store, {...second, id: second.id}, true), storage);
  assert.equal(switched.active_id, 'official');
  const saved = JSON.parse(storage.getItem(MODEL_PROFILES_KEY));
  assert.equal(saved.profiles.find(p => p.id === 'opencode').api_key, 'key-one');
  assert.equal(saved.profiles.find(p => p.id === 'official').api_key, 'key-two');
  assert.equal(JSON.parse(storage.getItem(ACTIVE_MODEL_KEY)).model, 'deepseek-flash');
  assert.deepEqual(Object.keys(profileToModel(activeProfile(switched))).sort(), ['api_key', 'api_url', 'model', 'provider', 'reasoning_effort']);
});

test('import accepts profile JSON, single config, plain API key and name=key lines', () => {
  const fallback = {provider: 'deepseek', api_url: 'https://api.deepseek.com', model: 'deepseek-flash',
    reasoning_effort: 'medium', api_key: ''};
  const list = parseModelImport(JSON.stringify({profiles: [
    {name: '官方', provider: 'deepseek', api_url: 'https://api.deepseek.com', model: 'deepseek-flash', api_key: 'sk-a'},
    {label: '本地', provider: 'llama', api_url: 'http://127.0.0.1:11434/v1', model: 'qwen2.5', reasoning_effort: 'none'},
  ]}), fallback);
  assert.equal(list.length, 2);
  assert.equal(list[0].api_key, 'sk-a');
  assert.equal(list[1].provider, 'llama');
  assert.notEqual(list[0].id, list[1].id);
  const single = parseModelImport(JSON.stringify({name: '单条', api_key: 'sk-b', base_url: 'https://api.deepseek.com/v1'}), fallback);
  assert.equal(single[0].name, '单条');
  assert.equal(single[0].api_url, 'https://api.deepseek.com/v1');
  assert.equal(single[0].api_key, 'sk-b');
  const duplicated = parseModelImport(JSON.stringify({id: 'existing-id', name: '重复', api_key: 'sk-c'}), fallback);
  assert.notEqual(duplicated[0].id, 'existing-id');
  const plain = parseModelImport('sk-plain-key\n', fallback);
  assert.equal(plain[0].api_key, 'sk-plain-key');
  const base64 = parseModelImport('dGVzdA==', fallback);
  assert.equal(base64[0].api_key, 'dGVzdA==');
  assert.throws(() => parseModelImport('null', fallback), /格式无效/);
  assert.throws(() => parseModelImport('[\"bad\"]', fallback), /无效条目/);
  assert.equal(plain[0].model, 'deepseek-flash');
  const lines = parseModelImport('官方=sk-one\n备用=sk-two\n', fallback);
  assert.deepEqual(lines.map(p => [p.name, p.api_key]), [['官方', 'sk-one'], ['备用', 'sk-two']]);
  assert.throws(() => parseModelImport('', fallback), /为空/);
  assert.throws(() => parseModelImport('{"foo":', fallback), /无法识别|格式/);
});

test('本地存储不可用时安全降级并返回保存失败', () => {
  const broken = {getItem() { throw new Error('SecurityError'); }, setItem() { throw new Error('SecurityError'); }};
  assert.doesNotThrow(() => loadModelStore(broken));
  assert.equal(loadModelStore(broken).profiles.length, 1);
  const saved = saveModelStore({profiles: [normalizeProfile({id: 'a'})], active_id: 'a'}, broken);
  assert.equal(saved.ok, false);
  assert.match(saved.error, /不可用/);
});

test('保存配置时镜像写入失败会回滚两个 storage key', () => {
  const data = new Map([[MODEL_PROFILES_KEY, 'old-models'], [ACTIVE_MODEL_KEY, 'old-mirror']]);
  let calls = 0;
  const storage = {
    getItem: key => data.get(key) ?? null,
    setItem(key, value) { calls += 1; if (calls === 2) throw new Error('QuotaExceededError'); data.set(key, value); },
    removeItem: key => data.delete(key),
  };
  const saved = saveModelStore({profiles: [normalizeProfile({id: 'a', api_key: 'k'})], active_id: 'a'}, storage);
  assert.equal(saved.ok, false);
  assert.equal(data.get(MODEL_PROFILES_KEY), 'old-models');
  assert.equal(data.get(ACTIVE_MODEL_KEY), 'old-mirror');
});

test('有 Key 无 API URL 的配置不会自动绑定到默认地址', () => {
  const profile = normalizeProfile({id: 'x', api_key: 'secret-key'});
  assert.equal(profile.api_url, '');
  assert.equal(profile.api_key, 'secret-key');
});

test('服务商名称可从接口地址辨认，旧“当前配置”名称会自动补全', () => {
  const opencode = normalizeProfile({id: 'oc', name: '当前配置 · deepseek-v4.1-flash', provider: 'deepseek',
    api_url: 'http://127.0.0.1:8790/v1', model: 'deepseek-v4.1-flash', reasoning_effort: 'low', api_key: 'k'});
  assert.equal(serviceLabel(opencode), 'OpenCode Go（本机转发）');
  assert.equal(opencode.name, 'OpenCode Go（本机转发） · deepseek-v4.1-flash');
  const official = normalizeProfile({id: 'ds', provider: 'deepseek', api_url: 'https://api.deepseek.com',
    model: 'deepseek-flash', reasoning_effort: 'medium', api_key: 'k'});
  assert.equal(serviceLabel(official), 'DeepSeek 官方');
  assert.match(profileOptionLabel(official, true), /DeepSeek 官方.*deepseek-flash.*当前/);
  const custom = normalizeProfile({id: 'c', name: '备用', provider: 'openai', api_url: 'https://proxy.example/v1', model: 'm'});
  assert.match(profileOptionLabel(custom), /备用（OpenAI 兼容（proxy\.example）） · m/);
  assert.equal(serviceLabel({provider: 'openai', api_url: 'https://api.openai.com/v1'}), 'OpenAI 官方');
  assert.match(serviceLabel({provider: 'openai', api_url: 'https://openai.com.attacker.example/v1'}), /OpenAI 兼容/);
  assert.match(serviceLabel({provider: 'siliconflow', api_url: 'https://siliconflow.attacker.example/v1'}), /siliconflow/);
  assert.match(serviceLabel({provider: 'deepseek', api_url: 'http://api.deepseek.com'}), /HTTP 明文/);
  assert.match(serviceLabel({provider: 'llama', api_url: 'https://remote.example/v1'}), /llama\.cpp（remote\.example）/);
});

test('upsert keeps unrelated profiles and remove refuses to drop the last one', () => {
  const a = normalizeProfile({id: 'a', name: 'A', api_url: 'https://a.example/v1', api_key: 'ka'});
  const b = normalizeProfile({id: 'b', name: 'B', api_url: 'https://b.example/v1', api_key: 'kb'});
  const store = {profiles: [a, b], active_id: 'a'};
  const updated = upsertProfile(store, {...a, api_key: 'ka2'}, false);
  assert.equal(updated.profiles.find(p => p.id === 'b').api_key, 'kb');
  assert.equal(updated.profiles.find(p => p.id === 'a').api_key, 'ka2');
  assert.equal(updated.active_id, 'a');
  const removed = removeProfile(store, 'a');
  assert.equal(removed.active_id, 'b');
  assert.equal(removed.profiles.length, 1);
  assert.throws(() => removeProfile(removed, 'b'), /至少保留/);
});
