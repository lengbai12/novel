import {createHash} from 'node:crypto';
import {mkdir, writeFile} from 'node:fs/promises';
import {strictCases} from './cases/custody-strict.mjs';
import {holdoutCases} from './cases/custody-holdout.mjs';
import {score, twoWayHit} from './metrics.mjs';
import {checkSources} from '../src/consistency.js';
import {CUSTODY_SYSTEM, EXTRACT_SCHEMA, custodyPrompt, searchCustodySources} from '../src/custody-check.js';
import {normalizeConfig, streamCompletion} from '../src/model.js';

const [dataset = 'strict'] = process.argv.slice(2);
if (dataset !== 'strict' && dataset !== 'holdout') throw new Error('用法：node eval/run-custody-strict.mjs [strict|holdout]');
const groups = dataset === 'holdout' ? holdoutCases : strictCases;
const datasetSha256 = createHash('sha256').update(JSON.stringify(groups)).digest('hex');
const ids = new Set();
for (const {cases} of groups) for (const c of cases) {
  if (ids.has(c.id) || !['conflict', 'uncertain', 'ok'].includes(c.label)) throw new Error(`重复 ID 或无效标签：${c.id}`);
  ids.add(c.id);
  const sources = checkSources(c.original, c.previous, c.fork, c.chapter, c.text);
  for (const {source_id, source_quote, target_quote} of c.expected ? [c.expected] : []) {
    if (!source_quote || !target_quote || !sources.find(s => s.id === source_id)?.text.includes(source_quote)
      || !sources.at(-1).text.includes(target_quote)) throw new Error(`无效标注引文：${c.id}`);
  }
}
console.log(`${dataset}: ${ids.size} cases, sha256=${datasetSha256}`);
const api_key = process.env.DEEPSEEK_API_KEY;
if (!api_key?.trim()) throw new Error('请设置 DEEPSEEK_API_KEY。');
// 应用侧 medium 映射到 DeepSeek 官方 API 的字面值 high。
const config = normalizeConfig({provider: 'deepseek', api_url: 'https://api.deepseek.com',
  model: 'deepseek-flash', reasoning_effort: 'medium', api_key});
const records = [];
for (const {group, cases} of groups) {
  records.push(...await Promise.all(cases.map(async c => {
    const sources = checkSources(c.original, c.previous, c.fork, c.chapter, c.text);
    const requests = [];
    const report = await searchCustodySources(sources, 12000, {check() {}, progress() {}, async extract(batch) {
      const request = {passages: batch.map(({id}) => id), reasoningObserved: false};
      requests.push(request);
      const out = await streamCompletion({config, messages: [{role: 'system', content: CUSTODY_SYSTEM},
        {role: 'user', content: custodyPrompt(batch)}], maxTokens: 8000, temperature: 0.1, thinking: true,
        schema: EXTRACT_SCHEMA, signal: AbortSignal.timeout(90_000), onDelta(kind, text) {
          if (kind === 'reasoning' && text) request.reasoningObserved = true;
        }});
      request.content = out.content;
      request.finish = out.finishReason;
      if (out.finishReason !== 'stop' || !out.content) throw new Error(`模型输出未正常结束：${out.finishReason}`);
      return JSON.parse(out.content);
    }});
    const predicted = report.incomplete ? 'invalid' : report.findings.some(f => f.certainty === 'conflict')
      ? 'conflict' : report.findings.length ? 'uncertain' : 'ok';
    // 明确冲突的引文命中必须来自实际升级的条目，不能用另一条待核对的引文代替。
    const hits = report.findings.filter(f => f.source_id === c.expected?.source_id && f.certainty === predicted)
      .map(f => twoWayHit({targetQuote: f.target_quote, sourceQuote: f.evidence_quote}, c.expected));
    return {group, id: c.id, label: c.label, expected: c.expected, sources, predicted,
      targetHit: hits.some(h => h.targetHit), evidenceHit: hits.some(h => h.evidenceHit), report, requests};
  })));
}
const summary = score(records);
const dir = new URL('./results/', import.meta.url);
await mkdir(dir, {recursive: true});
const filename = `search-deepseek-flash-high-${dataset}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
await writeFile(new URL(filename, dir), JSON.stringify({dataset, datasetSha256, model: config.model, reasoning_effort: 'high', summary, records}, null, 2));
console.table(records.map(({id, label, predicted, evidenceHit}) => ({id, label, predicted, evidenceHit})));
console.log(JSON.stringify(summary));
console.log(`eval/results/${filename}`);
