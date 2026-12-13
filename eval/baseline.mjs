// B0a 基线：现有“整章交给对话模型直判”的做法，复用 src/consistency.js 与 src/model.js。
import {CHECK_SYSTEM, CHECK_SCHEMA, checkSources, validateFindings} from '../src/consistency.js';
import {normalizeConfig, streamCompletion} from '../src/model.js';
import {twoWayHit} from './metrics.mjs';
import {evidenceList} from './rules.mjs';

export function buildSources(testCase) {
  const rows = scope => testCase.passages.filter(p => p.scope === scope)
    .map((p, index) => ({number: p.chapter ?? index + 1, title: p.id, text: p.text}));
  const original = rows('original');
  const previous = rows('if_previous');
  const fork = Math.max(...original.map(r => r.number));
  const target = testCase.passages.find(p => p.scope === 'target');
  // later_original 不交给检查器：产品里它同样不会进入依据范围。
  return {sources: checkSources(original, previous, fork, previous.length + 1, target.text)};
}

// expected 为案例的可接受依据列表：[{target_quote, source_quote}, …]。
// 只要有一条告警同时命中两端，evidenceHit 即为真；targetHit 只要求命中出错句。
export function predictFromFindings(findings, expected) {
  if (!findings.length) return {predicted: 'ok', targetHit: false, evidenceHit: false};
  const conflicts = findings.filter(f => f.certainty === 'conflict');
  const predicted = conflicts.length ? 'conflict' : 'uncertain';
  const pool = conflicts.length ? conflicts : findings;
  const hits = pool.map(f => twoWayHit({targetQuote: f.target_quote, sourceQuote: f.evidence_quote}, expected));
  return {
    predicted,
    targetHit: hits.some(h => h.targetHit),
    evidenceHit: hits.some(h => h.evidenceHit),
  };
}

export async function runBaseline(testCase, rawConfig, {signal = new AbortController().signal} = {}) {
  const config = normalizeConfig(rawConfig);
  const {sources} = buildSources(testCase);
  const prompt = JSON.stringify({premise: testCase.premise, target: 'target', sources});
  const started = performance.now();
  const record = {id: testCase.id, label: testCase.label, predicted: 'invalid', targetHit: false, evidenceHit: false};
  try {
    const result = await streamCompletion({
      config, signal, schema: CHECK_SCHEMA, thinking: false, maxTokens: 4000, temperature: 0.1,
      messages: [{role: 'system', content: CHECK_SYSTEM}, {role: 'user', content: prompt}],
      onDelta() {},
    });
    record.finishReason = result.finishReason;
    record.raw = result.content;
    record.usage = {prompt: result.promptTokens, completion: result.completionTokens};
    if (result.finishReason !== 'stop') throw new Error(`输出未正常结束（${result.finishReason}）`);
    const findings = validateFindings(JSON.parse(result.content), sources);
    record.findings = findings.map(({id, category, certainty, target_quote, source_id, evidence_quote, reason}) =>
      ({id, category, certainty, target_quote, source_id, evidence_quote, reason}));
    Object.assign(record, predictFromFindings(findings, evidenceList(testCase)));
  } catch (error) {
    record.error = String(error.message ?? error);
  }
  record.ms = Math.round(performance.now() - started);
  return record;
}
