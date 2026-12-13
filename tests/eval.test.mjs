import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {checkCustody, evidenceList, validateCase} from '../eval/rules.mjs';
import {score, quotesOverlap, trivialBaselines, alarmsPer10k, twoWayHit, formatBaselines} from '../eval/metrics.mjs';
import {buildSources, predictFromFindings, runBaseline} from '../eval/baseline.mjs';

const cases = JSON.parse(readFileSync(new URL('../eval/cases/custody.json', import.meta.url), 'utf8'));
const byId = id => cases.find(c => c.id === id);

test('案例集本身有效：引用能在段落中定位，标签与证据齐全', () => {
  assert.deepEqual(cases.flatMap(validateCase), []);
  assert.equal(new Set(cases.map(c => c.id)).size, cases.length);
  for (const label of ['conflict', 'uncertain', 'ok']) assert.ok(cases.some(c => c.label === label), label);
});

test('规则引擎在人工标注事实上与每个案例标签一致', () => {
  for (const c of cases) assert.equal(checkCustody(c).predicted, c.label, c.id);
});

test('冲突的证据正是人工标注的两端引用', () => {
  for (const c of cases.filter(x => x.label === 'conflict')) {
    const [finding] = checkCustody(c).findings;
    assert.ok(evidenceList(c).some(e => quotesOverlap(finding.source.quote, e.source_quote)
      && quotesOverlap(finding.target.quote, e.target_quote)), c.id);
  }
});

test('分叉后的原作既不能制造冲突，也不能替新正文补上取回动作', () => {
  assert.equal(checkCustody(byId('custody-07-later-original-ignored')).predicted, 'ok');
  assert.equal(checkCustody(byId('custody-08-later-original-not-a-rescue')).predicted, 'conflict');
});

test('时间跳跃、非唯一物品、指代不明都只降为证据不足，不报冲突', () => {
  for (const id of ['custody-03-time-gap', 'custody-10-ambiguous-item', 'custody-15-unresolved-pronoun']) {
    assert.equal(checkCustody(byId(id)).predicted, 'uncertain', id);
  }
});

test('规则只对目标段下结论：此前章节内部的差异不上报', () => {
  const c = structuredClone(byId('custody-01-direct-conflict'));
  c.label = 'ok';
  delete c.evidence;
  c.passages.find(p => p.id === 'target').text = '旅人没有回头。';
  c.events = c.events.filter(e => e.passage !== 'target');
  c.events.push({passage: 'orig-1', kind: 'use', item: 'umbrella', actor: 'traveler', quote: '把蓝伞交给守门人'});
  assert.equal(checkCustody(c).predicted, 'ok');
});

test('标注错误会被明确拒绝，而不是悄悄通过', () => {
  const bad = structuredClone(byId('custody-01-direct-conflict'));
  bad.events[0].quote = '这句话并不在原文里';
  assert.match(validateCase(bad).join('\n'), /不在段落/);
  assert.throws(() => checkCustody(bad));
  const later = structuredClone(byId('custody-08-later-original-not-a-rescue'));
  later.evidence = [{source_id: 'later', source_quote: '从柜子里取回了蓝伞', target_quote: '撑开蓝伞'}];
  assert.match(validateCase(later).join('\n'), /分叉后的原作/);
});

test('指标：混淆矩阵、精确率/召回率、合理情节误报与无可用答案', () => {
  const result = score([
    {label: 'conflict', predicted: 'conflict', evidenceHit: true},
    {label: 'conflict', predicted: 'ok'},
    {label: 'ok', predicted: 'conflict'},
    {label: 'ok', predicted: 'ok'},
    {label: 'uncertain', predicted: 'conflict'},
    {label: 'conflict', predicted: 'invalid'},
  ]);
  assert.equal(result.conflictPrecision, 1 / 3);
  assert.equal(result.conflictRecall, 1 / 3);
  assert.equal(result.falseAlarmRate, 1 / 2);
  assert.equal(result.uncertainAsConflict, 1);
  assert.equal(result.invalid, 1);
  assert.equal(result.evidenceHitRate, 1);
  assert.equal(score([]).accuracy, null);
});

test('B0 输入只含分叉前原作、此前 IF 与目标段，分叉后原作被排除', () => {
  const {sources} = buildSources(byId('custody-08-later-original-not-a-rescue'));
  assert.deepEqual(sources.map(s => s.id), ['original-1', 'target']);
  assert.equal(JSON.stringify(sources).includes('取回了蓝伞'), false);
  assert.deepEqual(buildSources(byId('custody-09-previous-if-chapter')).sources.map(s => s.id),
    ['original-1', 'if-1', 'target']);
});

test('B0 结果映射：无问题→ok，仅证据不足→uncertain，含冲突→conflict', () => {
  const expected = {target_quote: '撑开蓝伞', source_quote: '把蓝伞交给守门人'};
  assert.equal(predictFromFindings([], expected).predicted, 'ok');
  assert.equal(predictFromFindings([{certainty: 'uncertain', target_quote: '甲', evidence_quote: '乙'}], expected).predicted, 'uncertain');
  const both = predictFromFindings([{certainty: 'conflict', target_quote: '撑开蓝伞挡雨', evidence_quote: '把蓝伞交给守门人'}], expected);
  assert.deepEqual(both, {predicted: 'conflict', targetHit: true, evidenceHit: true});
});

test('双端定位：只命中出错句不算两端都对', () => {
  const expected = {target_quote: '撑开蓝伞', source_quote: '把蓝伞交给守门人'};
  const onlyTarget = predictFromFindings([{certainty: 'conflict', target_quote: '撑开蓝伞挡雨', evidence_quote: '完全无关的依据'}], expected);
  assert.deepEqual(onlyTarget, {predicted: 'conflict', targetHit: true, evidenceHit: false});
  assert.deepEqual(twoWayHit({targetQuote: '甲', sourceQuote: '乙'}, expected), {targetHit: false, evidenceHit: false});
  // 命中依据句但出错句错了，同样不算对。
  assert.equal(twoWayHit({targetQuote: '无关', sourceQuote: '把蓝伞交给守门人'}, expected).evidenceHit, false);
});

test('平凡基线：总是没问题 / 总是冲突，数据不平衡时尤其要看', () => {
  const data = [
    {label: 'ok', predicted: 'ok'}, {label: 'ok', predicted: 'ok'}, {label: 'ok', predicted: 'ok'},
    {label: 'conflict', predicted: 'conflict'}, {label: 'uncertain', predicted: 'uncertain'},
  ];
  const {alwaysOk, alwaysConflict} = trivialBaselines(data);
  assert.equal(alwaysOk.accuracy, 3 / 5);
  assert.equal(alwaysOk.conflictRecall, 0);
  assert.equal(alwaysOk.falseAlarmRate, 0);
  assert.equal(alwaysConflict.falseAlarmRate, 1);
  assert.equal(alwaysConflict.conflictRecall, 1);
  assert.match(formatBaselines(data), /总是“没问题”：总体一致 60%/);
});

test('未改动原文上的告警密度：每 1 万字', () => {
  assert.equal(alarmsPer10k(3, 30000), 1);
  assert.equal(alarmsPer10k(0, 50000), 0);
  assert.equal(alarmsPer10k(5, 0), null);
  assert.equal(alarmsPer10k(5, Number.NaN), null);
});

test('规则引擎在冲突案例上两端都命中人工标注的证据', () => {
  for (const c of cases.filter(x => x.label !== 'ok')) {
    const hits = checkCustody(c).findings.map(f => twoWayHit({targetQuote: f.target.quote, sourceQuote: f.source.quote}, evidenceList(c)));
    assert.ok(hits.some(h => h.evidenceHit), c.id);
  }
});

function mockModel(t, respond) {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  globalThis.fetch = async () => {
    const content = typeof respond === 'function' ? respond() : respond;
    const body = `data: ${JSON.stringify({choices: [{delta: {content}, finish_reason: 'stop'}]})}\n\ndata: [DONE]\n\n`;
    return new Response(body);
  };
}
const config = {provider: 'openai', api_url: 'https://mock.invalid/v1', model: 'mock', reasoning_effort: 'none', api_key: 'x'};

test('B0 运行器：证据能定位的冲突被计为 conflict', async t => {
  const c = byId('custody-01-direct-conflict');
  mockModel(t, JSON.stringify({findings: [{category: 'custody', certainty: 'conflict',
    target_quote: '撑开蓝伞挡雨', source_id: 'original-1', evidence_quote: '把蓝伞交给守门人', reason: '缺少取回'}]}));
  const record = await runBaseline(c, config);
  assert.equal(record.predicted, 'conflict');
  assert.equal(record.evidenceHit, true);
  assert.equal(record.error, undefined);
});

test('B0 运行器：捏造引用、坏 JSON、截断都记为无可用答案，不当作通过', async t => {
  const c = byId('custody-02-retrieved');
  mockModel(t, JSON.stringify({findings: [{category: 'custody', certainty: 'conflict',
    target_quote: '凭空的句子', source_id: 'original-1', evidence_quote: '把蓝伞交给守门人', reason: 'x'}]}));
  assert.equal((await runBaseline(c, config)).predicted, 'invalid');
  mockModel(t, '这不是 JSON');
  assert.equal((await runBaseline(c, config)).predicted, 'invalid');
  const original = globalThis.fetch;
  globalThis.fetch = async () => new Response(`data: ${JSON.stringify({choices: [{delta: {content: '{"findings":'}, finish_reason: 'length'}]})}\n\n`);
  const truncated = await runBaseline(c, config);
  globalThis.fetch = original;
  assert.equal(truncated.predicted, 'invalid');
  assert.match(truncated.error, /length/);
});

test('多条可接受依据：命中其中任一条的两端即算对', () => {
  const expected = [
    {target_quote: '用铜钥匙打开了锁', source_quote: '铜钥匙仍挂在守门人腰间'},
    {target_quote: '用铜钥匙打开了锁', source_quote: '守门人用铜钥匙锁上了侧门'},
  ];
  assert.equal(twoWayHit({targetQuote: '又用铜钥匙打开了锁', sourceQuote: '守门人用铜钥匙锁上了侧门，随后回到屋里'}, expected).evidenceHit, true);
  assert.equal(twoWayHit({targetQuote: '又用铜钥匙打开了锁', sourceQuote: '无关的句子'}, expected).evidenceHit, false);
  assert.equal(twoWayHit({targetQuote: 'x', sourceQuote: 'y'}, []).targetHit, false);
});

test('案例 05 有两条可接受依据；01、12 标注为有争议', () => {
  assert.equal(evidenceList(byId('custody-05-same-passage-conflict')).length, 2);
  assert.ok(byId('custody-01-direct-conflict').disputed && byId('custody-12-lost-then-used').disputed);
});
