import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {applyRules} from '../eval/rules.mjs';
import {buildAliasMap, cleanEvents, extractCase, orderByText, goldEvents, matchEvents, normalizeName, summarizeExtraction, toRuleCase} from '../eval/extract.mjs';
import {splitSentenceSpans} from '../src/custody-events.js';

const cases = JSON.parse(readFileSync(new URL('../eval/cases/custody.json', import.meta.url), 'utf8'));
const byId = id => cases.find(c => c.id === id);
const config = {provider: 'openai', api_url: 'https://mock.invalid/v1', model: 'mock', reasoning_effort: 'none', api_key: 'x'};

test('名称规范化：去限定词、代词记为未确定，不做同义合并', () => {
  assert.equal(normalizeName('那把蓝伞'), '蓝伞');
  assert.equal(normalizeName('一只水壶'), '水壶');
  assert.equal(normalizeName('备用钥匙'), '备用钥匙');
  assert.equal(normalizeName('铜钥匙'), '铜钥匙');
  assert.equal(normalizeName('他'), '?');
  assert.equal(normalizeName('?'), '?');
  assert.equal(normalizeName(null), '');
  // 故意不合并：“伞”和“蓝伞”是两个名字，这是实体对齐要解决的问题
  assert.notEqual(normalizeName('伞'), normalizeName('蓝伞'));
});

test('清洗事件：引用必须逐字出现在所属段落，坏条目被丢弃并计数', () => {
  const passages = [{id: 'a', text: '旅人把蓝伞交给守门人。三天后，他回来了。'}];
  const {events, dropped} = cleanEvents([
    {passage: 'a', kind: 'give', item: '蓝伞', actor: '旅人', to: '守门人', from: '', quote: '把蓝伞交给守门人', plural_hint: false},
    {passage: 'a', kind: 'gap', item: '', actor: '', to: '', from: '', quote: '三天后', plural_hint: false},
    {passage: 'a', kind: 'use', item: '蓝伞', actor: '旅人', to: '', from: '', quote: '凭空编造的句子', plural_hint: false},
    {passage: 'zzz', kind: 'use', item: '蓝伞', actor: '旅人', to: '', from: '', quote: '旅人', plural_hint: false},
    {passage: 'a', kind: 'dance', item: '蓝伞', actor: '旅人', to: '', from: '', quote: '旅人', plural_hint: false},
    {passage: 'a', kind: 'give', item: '蓝伞', actor: '旅人', to: '', from: '', quote: '把蓝伞交给守门人', plural_hint: false},
  ], passages);
  assert.equal(events.length, 2);
  assert.deepEqual(dropped, {unknown_passage: 1, bad_kind: 1, quote_not_found: 1, missing_field: 1});
});

test('事件用 passage + sentence 报告位置，同一段内的重复引文可区分', () => {
  const passages = [{id: 'a', text: '甲举起蓝伞。后来，甲举起蓝伞。'}];
  const base = {passage: 'a', kind: 'use', item: '蓝伞', actor: '甲', to: '', from: '', quote: '甲举起蓝伞', plural_hint: false};
  const {events, dropped} = cleanEvents([{...base, sentence: 0}, {...base, sentence: 1}], passages);
  assert.equal(events.length, 2);
  assert.equal(dropped.quote_not_found, 0);
  assert.notEqual(events[0].offset, events[1].offset);
  assert.ok(events[0].offset < events[1].offset);
});

test('句子切分保留引号边界且不产生空白句，错误 sentence 或跨句引用被严格拒绝', () => {
  const spans = splitSentenceSpans('\n他走了。"等等。"她说。');
  assert.ok(spans.every(span => span.text.trim()));
  assert.equal(spans[0].text, '他走了。');
  assert.match(spans[1].text, /^"/);
  const passages = [{id: 'a', text: '甲举起蓝伞。后来，甲举起蓝伞。'}];
  const base = {passage: 'a', kind: 'use', item: '蓝伞', actor: '甲', to: '', from: '', quote: '甲举起蓝伞', plural_hint: false};
  const {events, dropped} = cleanEvents([
    {...base, sentence: 0, quote: '后来，甲举起蓝伞'},
    {...base, sentence: 0, quote: '甲举起蓝伞。后来'},
    {...base, sentence: 5},
  ], passages);
  assert.equal(events.length, 0);
  assert.equal(dropped.quote_not_found, 3);
});

test('抽取的事件交给规则：同场景无取回 → 冲突；提示同类不止一件 → 证据不足', () => {
  const c = byId('custody-01-direct-conflict');
  const events = [
    {passage: 'orig-1', kind: 'give', item: '蓝伞', actor: '旅人', to: '守门人', quote: '把蓝伞交给守门人', plural_hint: false},
    {passage: 'target', kind: 'use', item: '蓝伞', actor: '旅人', quote: '撑开蓝伞挡雨', plural_hint: false},
  ];
  assert.equal(applyRules(toRuleCase(c, events)).predicted, 'conflict');
  const plural = events.map(e => ({...e, plural_hint: true}));
  assert.equal(applyRules(toRuleCase(c, plural)).predicted, 'uncertain');
});

test('名称不同时：能被别名合并的看得到冲突，完全不同的叫法仍看不到——这是实体对齐尚未解决的部分', () => {
  const c = byId('custody-01-direct-conflict');
  const base = [
    {passage: 'orig-1', kind: 'give', item: '蓝伞', actor: '旅人', to: '守门人', quote: '把蓝伞交给守门人', plural_hint: false},
  ];
  const withName = item => [...base, {passage: 'target', kind: 'use', item, actor: '旅人', quote: '撑开蓝伞挡雨', plural_hint: false}];
  assert.equal(applyRules(toRuleCase(c, withName('伞'))).predicted, 'conflict');
  assert.equal(applyRules(toRuleCase(c, withName('雨具'))).predicted, 'ok');
});

test('人工事件换成名称后与自身完全匹配；少一条则漏抽，多一条则多抽', () => {
  const c = byId('custody-02-retrieved');
  const gold = goldEvents(c);
  assert.equal(gold.length, 3);
  const same = matchEvents(gold, gold);
  assert.deepEqual([same.tp, same.fp, same.fn], [3, 0, 0]);
  assert.equal(same.actorCorrect, same.actorTotal);
  const fewer = matchEvents(gold, gold.slice(1));
  assert.deepEqual([fewer.tp, fewer.fn], [2, 1]);
  const more = matchEvents(gold, [...gold, {...gold[0], quote: '另一个无关事件', passage: 'target'}]);
  assert.equal(more.fp, 1);
});

test('分叉后的原作事件不进入人工事件（也不应被抽取）', () => {
  const gold = goldEvents(byId('custody-07-later-original-ignored'));
  assert.equal(gold.some(e => e.passage === 'later'), false);
});

function mockModel(t, content) {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  globalThis.fetch = async () => new Response(
    `data: ${JSON.stringify({choices: [{delta: {content}, finish_reason: 'stop'}]})}\n\ndata: [DONE]\n\n`);
}

test('抽取运行器：正确的抽取得到正确的最终判断，且不把分叉后的原作发给模型', async t => {
  let sent = '';
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  globalThis.fetch = async (_url, options) => {
    sent = options.body;
    const content = JSON.stringify({events: [
      {passage: 'orig-1', kind: 'give', item: '蓝伞', actor: '旅人', to: '守门人', from: '', quote: '把蓝伞交给守门人', plural_hint: false},
      {passage: 'target', kind: 'use', item: '蓝伞', actor: '旅人', to: '', from: '', quote: '撑开蓝伞', plural_hint: false},
    ]});
    return new Response(`data: ${JSON.stringify({choices: [{delta: {content}, finish_reason: 'stop'}]})}\n\ndata: [DONE]\n\n`);
  };
  const record = await extractCase(byId('custody-08-later-original-not-a-rescue'), config);
  assert.equal(record.predicted, 'conflict');
  assert.equal(record.error, undefined);
  assert.equal(sent.includes('取回了蓝伞'), false);
  assert.ok(record.tp >= 2);
});

test('抽取运行器：编造的引用被丢弃，坏 JSON 记为无可用答案', async t => {
  mockModel(t, JSON.stringify({events: [
    {passage: 'target', kind: 'use', item: '蓝伞', actor: '旅人', to: '', from: '', quote: '这句话不在正文里', plural_hint: false},
  ]}));
  const record = await extractCase(byId('custody-01-direct-conflict'), config);
  assert.equal(record.dropped.quote_not_found, 1);
  assert.equal(record.predicted, 'ok');
  mockModel(t, '不是 JSON');
  assert.equal((await extractCase(byId('custody-01-direct-conflict'), config)).predicted, 'invalid');
});

test('抽取汇总：精确率、召回率、丢弃统计；失败的案例不计入', () => {
  const summary = summarizeExtraction([
    {tp: 3, fp: 1, fn: 1, actorCorrect: 2, actorTotal: 3, linkCorrect: 1, linkTotal: 1, rawCount: 5, dropped: {quote_not_found: 1}},
    {error: '失败'},
  ]);
  assert.equal(summary.precision, 3 / 4);
  assert.equal(summary.recall, 3 / 4);
  assert.equal(summary.failed, 1);
  assert.equal(summary.dropped.quote_not_found, 1);
});

test('事件顺序由正文位置决定，而不是模型列出的顺序', () => {
  const passages = [{id: 'a', text: '旅人把蓝伞交给守门人。三天后，旅人撑着蓝伞。'}, {id: 'b', text: '后来他离开了。'}];
  const event = (passage, kind, quote) => ({passage, kind, quote, item: '蓝伞', actor: '旅人', to: '守门人', from: '', plural_hint: false});
  const shuffled = [event('b', 'use', '他离开了'), event('a', 'use', '撑着蓝伞'), event('a', 'gap', '三天后'), event('a', 'give', '把蓝伞交给守门人')];
  assert.deepEqual(orderByText(shuffled, passages).map(e => e.kind), ['give', 'gap', 'use', 'use']);
  // 位置相同的事件保持模型给出的相对顺序
  const tie = [event('a', 'take', '三天后'), event('a', 'use', '三天后')];
  assert.deepEqual(orderByText(tie, passages).map(e => e.kind), ['take', 'use']);
});

test('模型把使用排在“三天后”之前时，规则仍判为证据不足', () => {
  const c = byId('custody-03-time-gap');
  const passages = c.passages.filter(p => p.scope !== 'later_original');
  const raw = [
    {passage: 'orig-1', kind: 'give', item: '蓝伞', actor: '旅人', to: '守门人', from: '', quote: '把蓝伞交给守门人', plural_hint: false},
    {passage: 'target', kind: 'use', item: '蓝伞', actor: '旅人', to: '', from: '', quote: '手里撑着蓝伞', plural_hint: false},
    {passage: 'target', kind: 'gap', item: '', actor: '', to: '', from: '', quote: '三天后', plural_hint: false},
  ];
  const {events} = cleanEvents(raw, passages);
  assert.equal(applyRules(toRuleCase(c, events)).predicted, 'uncertain');
});

test('别名合并：光杆名词唯一对应一个具体名称才合并；有歧义不合并；不同物品不合并', () => {
  const ev = item => ({kind: 'use', item});
  assert.deepEqual(buildAliasMap([ev('蓝伞'), ev('伞')]), {'伞': '蓝伞'});
  assert.deepEqual(buildAliasMap([ev('铜钥匙'), ev('备用钥匙'), ev('钥匙')]), {});
  assert.deepEqual(buildAliasMap([ev('铜钥匙'), ev('备用钥匙')]), {});
  assert.deepEqual(buildAliasMap([ev('水壶'), {kind: 'gap', item: ''}]), {});
});

test('同一把伞被叫成“蓝伞”和“伞”时不再产生假冲突', () => {
  const c = byId('custody-02-retrieved');
  const events = [
    {passage: 'orig-1', kind: 'give', item: '蓝伞', actor: '旅人', to: '守门人', from: '', quote: '把蓝伞交给守门人', plural_hint: false},
    {passage: 'orig-1', kind: 'holds', item: '伞', actor: '守门人', to: '', from: '门边的架子', quote: '守门人把伞靠在门边的架子上', plural_hint: false},
    {passage: 'target', kind: 'take', item: '蓝伞', actor: '旅人', to: '', from: '守门人', quote: '向守门人要回了蓝伞', plural_hint: false},
    {passage: 'target', kind: 'use', item: '伞', actor: '旅人', to: '', from: '', quote: '撑开伞挡雨', plural_hint: false},
  ];
  assert.equal(applyRules(toRuleCase(c, events)).predicted, 'ok');
});

test('同类不止一件的提示写在光杆名词上，也会传给被并入的具体物品', () => {
  const c = byId('custody-10-ambiguous-item');
  const events = [
    {passage: 'orig-1', kind: 'give', item: '蓝伞', actor: '旅人', to: '守门人', from: '', quote: '把一把蓝伞交给守门人', plural_hint: false},
    {passage: 'orig-1', kind: 'holds', item: '伞', actor: '守门人的架子', to: '', from: '', quote: '守门人的架子上本来就插着好几把伞', plural_hint: true},
    {passage: 'target', kind: 'use', item: '蓝伞', actor: '旅人', to: '', from: '', quote: '撑开一把蓝伞', plural_hint: false},
  ];
  assert.equal(applyRules(toRuleCase(c, events)).predicted, 'uncertain');
});
