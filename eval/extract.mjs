// 事实抽取：让模型从段落中抽出与物品有关的事件（带逐字引用），再交给规则引擎判断。
// 抽取质量决定整个方案的上限，所以这里单独评测：与人工事件比，也看喂给规则后的结果。
import {normalizeConfig, streamCompletion} from '../src/model.js';
import {applyRules, evidenceList} from './rules.mjs';
import {quotesOverlap, twoWayHit} from './metrics.mjs';

import {EXTRACT_SCHEMA, EXTRACT_SYSTEM, cleanEvents, normalizeName} from '../src/custody-events.js';
import {custodyPrompt} from '../src/custody-check.js';
export {EXTRACT_SYSTEM, cleanEvents, normalizeName, orderByText} from '../src/custody-events.js';

// 保守的别名合并：只有当某个名称是且仅是某一个更具体名称的“结尾”（如“伞” ⊂ “蓝伞”），才把它并入后者。
// 若有多个具体名称都以它结尾（“钥匙”对“铜钥匙”“备用钥匙”），无法判断指谁，不合并。
// 这是启发式，只为避免同一物品被拆成两个名字而产生假冲突；真实的实体对齐需要更多信息。
export function buildAliasMap(events) {
  const names = [...new Set(events.filter(e => e.kind !== 'gap').map(e => e.item))];
  const map = {};
  for (const name of names) {
    const specifics = names.filter(other => other !== name && other.length > name.length && other.endsWith(name));
    if (specifics.length === 1) map[name] = specifics[0];
  }
  return map;
}

// 把抽取结果变成规则引擎能吃的案例：别名合并后，同名物品合并；任一事件提示“同类不止一件”则视为不唯一。
export function toRuleCase(testCase, rawEvents) {
  const alias = buildAliasMap(rawEvents);
  const events = rawEvents.map(e => (e.kind === 'gap' ? e : {...e, item: alias[e.item] ?? e.item}));
  const items = {};
  for (const event of events) {
    if (event.kind === 'gap') continue;
    items[event.item] ??= {name: event.item, unique: true};
    if (event.plural_hint) items[event.item].unique = false;
  }
  return {passages: testCase.passages, items, names: {}, events, alias};
}

// 与人工事件比较时，把 id 换成名称，并抹平几种等价类型。
const CLASS_OF = {holds: 'observe', use: 'observe', take: 'acquire', retrieve: 'acquire', give: 'give', lose: 'lose', gap: 'gap'};

export function goldEvents(testCase) {
  const scope = new Map(testCase.passages.map(p => [p.id, p.scope]));
  const name = id => normalizeName(testCase.names?.[id] ?? testCase.items?.[id]?.name ?? id);
  return testCase.events.filter(e => scope.get(e.passage) !== 'later_original').map(e => ({
    passage: e.passage, kind: e.kind, quote: e.quote,
    item: e.kind === 'gap' ? '' : normalizeName(testCase.items?.[e.item]?.name ?? e.item),
    actor: name(e.actor), to: name(e.to), from: name(e.from),
  }));
}

export function matchEvents(gold, extracted) {
  const used = new Set();
  let matched = 0;
  const detail = {actorCorrect: 0, actorTotal: 0, linkCorrect: 0, linkTotal: 0};
  for (const g of gold) {
    const index = extracted.findIndex((x, i) => !used.has(i)
      && x.passage === g.passage && CLASS_OF[x.kind] === CLASS_OF[g.kind]
      && quotesOverlap(x.quote, g.quote) && (g.kind === 'gap' || x.item === g.item));
    if (index < 0) continue;
    used.add(index); matched += 1;
    const x = extracted[index];
    if (g.kind !== 'gap' && g.kind !== 'lose') { detail.actorTotal += 1; detail.actorCorrect += x.actor === g.actor; }
    if (g.kind === 'give') { detail.linkTotal += 1; detail.linkCorrect += x.to === g.to; }
    if (g.kind === 'take' && g.from) { detail.linkTotal += 1; detail.linkCorrect += x.from === g.from; }
  }
  return {tp: matched, fp: extracted.length - matched, fn: gold.length - matched, ...detail};
}

export async function extractCase(testCase, rawConfig, {signal = new AbortController().signal} = {}) {
  const config = normalizeConfig(rawConfig);
  const passages = testCase.passages.filter(p => p.scope !== 'later_original');
  const record = {id: testCase.id, label: testCase.label, predicted: 'invalid', targetHit: false, evidenceHit: false};
  const started = performance.now();
  try {
    const result = await streamCompletion({
      config, signal, schema: EXTRACT_SCHEMA, thinking: false, maxTokens: 8000, temperature: 0.1,
      messages: [{role: 'system', content: EXTRACT_SYSTEM},
        {role: 'user', content: custodyPrompt(passages)}],
      onDelta() {},
    });
    record.raw = result.content;
    record.usage = {prompt: result.promptTokens, completion: result.completionTokens};
    if (result.finishReason !== 'stop') throw new Error(`输出未正常结束（${result.finishReason}）`);
    const parsed = JSON.parse(result.content);
    if (!Array.isArray(parsed.events)) throw new Error('返回里没有 events 数组');
    const {events, dropped} = cleanEvents(parsed.events, passages);
    const gold = goldEvents(testCase);
    const verdict = applyRules(toRuleCase(testCase, events));
    const hits = verdict.findings.filter(f => f.verdict === verdict.predicted)
      .map(f => twoWayHit({targetQuote: f.target.quote, sourceQuote: f.source.quote}, evidenceList(testCase)));
    Object.assign(record, {
      predicted: verdict.predicted, findings: verdict.findings, extracted: events, dropped,
      rawCount: parsed.events.length, gold: gold.length, ...matchEvents(gold, events),
      targetHit: hits.some(h => h.targetHit), evidenceHit: hits.some(h => h.evidenceHit),
    });
  } catch (error) {
    record.error = String(error.message ?? error);
  }
  record.ms = Math.round(performance.now() - started);
  return record;
}

export function summarizeExtraction(records) {
  const ok = records.filter(r => !r.error);
  const sum = key => ok.reduce((n, r) => n + (r[key] ?? 0), 0);
  const tp = sum('tp'); const fp = sum('fp'); const fn = sum('fn');
  const ratio = (n, d) => (d ? n / d : null);
  const precision = ratio(tp, tp + fp);
  const recall = ratio(tp, tp + fn);
  const dropped = {};
  for (const r of ok) for (const [k, v] of Object.entries(r.dropped ?? {})) dropped[k] = (dropped[k] ?? 0) + v;
  return {
    cases: records.length, failed: records.length - ok.length, tp, fp, fn, precision, recall,
    f1: precision !== null && recall !== null && precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : null,
    actorAccuracy: ratio(sum('actorCorrect'), sum('actorTotal')),
    linkAccuracy: ratio(sum('linkCorrect'), sum('linkTotal')),
    rawEvents: sum('rawCount'), dropped,
  };
}
