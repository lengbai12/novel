import test from 'node:test';
import assert from 'node:assert/strict';
import {checkCustodySources, explainCustodyUncertainty} from '../src/custody-check.js';

const prior = '旅人把蓝伞交给守门人';
const retained = '守门人始终把唯一的蓝伞锁在柜里';
const simultaneous = '同一时刻，旅人撑开同一把蓝伞';
const event = (kind, quote, fields = {}) => ({passage: 'target', kind, quote, item: '蓝伞',
  actor: '旅人', to: '', from: '', plural_hint: false, ...fields});
const give = event('give', prior, {passage: 'original-1', to: '守门人'});
function check(text, events) {
  return checkCustodySources({events}, [
    {id: 'original-1', label: '分叉章', text: `${prior}。`},
    {id: 'target', label: '待检查章', text},
  ]);
}

test('明确同时持有与使用同一件物品时，按正文顺序定位两端', () => {
  const {findings, incomplete} = check(`${retained}。${simultaneous}。`, [
    event('use', simultaneous), event('holds', retained, {actor: '守门人'}),
  ]);
  assert.equal(incomplete, false);
  assert.equal(findings[0].certainty, 'conflict');
  assert.equal(findings[0].evidence_quote, retained);
  assert.equal(findings[0].target_quote, simultaneous);
});

test('缺少交接或有时间跳跃只提示证据不足，明确取回记录为变化', () => {
  const use = '旅人撑开蓝伞';
  assert.equal(check(`${use}。`, [give, event('use', use)]).findings[0].certainty, 'uncertain');
  const gap = event('gap', '三天后', {actor: '', item: ''});
  assert.equal(check(`三天后，${use}。`, [give, event('use', use), gap]).findings[0].certainty, 'uncertain');
  const take = '旅人从守门人手中取回蓝伞';
  const result = check(`${take}。${use}。`, [give, event('take', take, {from: '守门人'}), event('use', use)]);
  assert.deepEqual(result.findings, []);
  assert.equal(result.transitions[0].quote, take);
});

test('引用找不到、位置有歧义、来源不在范围内，均不得显示为未发现矛盾', () => {
  const use = '旅人撑开蓝伞';
  assert.equal(check(`${use}。`, [event('use', '不存在的引用')]).incomplete, true);
  assert.equal(check(`${use}。${use}。`, [event('use', use)]).incomplete, true);
  assert.equal(check(`${use}。`, [event('use', use, {passage: 'later'})]).incomplete, true);
  assert.throws(() => checkCustodySources({}, []), /检查未完成/);
});

test('引用含明确否定时，即使抽取误报持有也不升级为明确矛盾', () => {
  const negated = '守门人并未始终握着唯一的蓝伞';
  const {findings} = check(`${negated}。${simultaneous}。`, [
    event('holds', negated, {actor: '守门人'}), event('use', simultaneous),
  ]);
  assert.equal(findings[0].certainty, 'uncertain');
});


test('引用漏掉同句中的梦境或假设限定词时，不升级为明确矛盾', () => {
  const events = [event('holds', retained, {actor: '守门人'}), event('use', simultaneous)];
  for (const text of [`旅人梦见${retained}。${simultaneous}。`,
    `如果${retained}，${simultaneous}，那就说不通了。`]) {
    const {findings} = check(text, events);
    assert.equal(findings[0]?.certainty, 'uncertain', text);
  }
});

test('长文本按预算拆批，无损重组且跨批证据仍定位到原章', async () => {
  const {batchCustodySources, checkCustodyBatches, custodyPrompt} = await import('../src/custody-check.js');
  const text = `${'天气晴。'.repeat(30)}${retained}。${simultaneous}。`;
  const sources = [{id: 'target', text, label: '目标章'}];
  const batches = batchCustodySources(sources, 180);
  assert.ok(batches.length > 1);
  assert.ok(batches.every(batch => Buffer.byteLength(custodyPrompt(batch)) <= 180));
  assert.equal(batches.flat().map(part => part.text).join(''), text);
  const extract = batch => ({events: batch.flatMap(part => [
    event('holds', retained, {actor: '守门人'}), event('use', simultaneous),
  ].filter(e => part.text.includes(e.quote)).map(e => ({...e, passage: part.id})))});
  const report = await checkCustodyBatches(sources, batches, {extract, check() {}, progress() {}});
  assert.equal(report.coverage.checked, batches.length);
  assert.equal(report.findings[0].source_id, 'target');
  assert.equal(report.findings[0].target_offset, text.indexOf(simultaneous));
  const partial = await checkCustodyBatches(sources, batches, {
    extract: batch => { if (batch === batches[0]) throw Error('模拟请求失败'); return extract(batch); },
    check() {}, progress() {},
  });
  assert.equal(partial.incomplete, true);
  assert.deepEqual(partial.findings, []);
  assert.deepEqual(partial.coverage.failed, [{batch: 1, sources: ['target'], reason: '批次执行失败（Error）'}]);
});


test('抽取省略同时标记时，从原文间隔识别；不跨越其他叙述', () => {
  const use = '旅人在车站撑开同一把蓝伞';
  const events = [event('holds', retained, {actor: '守门人'}), event('use', use)];
  assert.equal(check(`${retained}。同一时刻，${use}。`, events).findings[0].certainty, 'conflict');
  assert.equal(check(`${retained}。同一时刻，街上响起了钟声。${use}。`, events).findings[0].certainty, 'uncertain');
  assert.equal(check(`${retained}。\n\n同一时刻，${use}。`, events).findings[0].certainty, 'uncertain');
});

test('段落 id 标错但引用在全部输入中唯一出现时，按原文纠正并计数', () => {
  const text = '厨师用那把汤勺尝了汤';
  const lend = '厨师把汤勺借给帮工';
  const sources = [{id: 'original-1', label: '前文', text: `${lend}。`}, {id: 'target', label: '待查', text: `${text}。`}];
  const wrong = {kind: 'give', quote: lend, item: '汤勺', actor: '厨师', to: '帮工', from: '', plural_hint: false};
  const result = checkCustodySources({events: [{...wrong, passage: 'target'},
    {kind: 'use', quote: text, item: '汤勺', actor: '厨师', to: '', from: '', plural_hint: false, passage: 'target'}]}, sources);
  assert.equal(result.incomplete, false);
  assert.equal(result.repaired.relocated, 1);
  // 引用在多个段落中出现时无法确定归属，仍须报告未完成
  const twice = [{id: 'original-1', label: '前文', text: `${lend}。`}, {id: 'target', label: '待查', text: `${lend}。`}];
  assert.equal(checkCustodySources({events: [{...wrong, passage: 'target'}]}, twice).repaired.relocated, 0);
  assert.equal(checkCustodySources({events: [{...wrong, passage: 'target', quote: '并不存在'}]}, sources).incomplete, true);
});

test('真实 take 误填 to 且原句没有给予动词时不会被反转成 give', () => {
  const sources = [{id: 'original-1', label: '前文', text: '守门人拿着蓝伞。'},
    {id: 'target', label: '待查', text: '旅人从守门人手里拿回蓝伞。'}];
  const events = [
    {passage: 'original-1', kind: 'holds', item: '蓝伞', actor: '守门人', to: '', from: '', quote: '守门人拿着蓝伞', plural_hint: false},
    {passage: 'target', kind: 'take', item: '蓝伞', actor: '旅人', to: '守门人', from: '守门人', quote: '旅人从守门人手里拿回蓝伞', plural_hint: false},
  ];
  const result = checkCustodySources({events}, sources);
  assert.equal(result.repaired.direction, 0);
});

test('把“交回”标成 take 并带接收者时，按 give 处理，后续使用不再误报', () => {
  const sources = [{id: 'original-1', label: '前文', text: '教练把秒表交给队员。'},
    {id: 'target', label: '待查', text: '队员把秒表交回教练手里。教练用它计时。'}];
  const base = {item: '秒表', plural_hint: false, from: ''};
  const result = checkCustodySources({events: [
    {...base, passage: 'original-1', kind: 'give', actor: '教练', to: '队员', quote: '教练把秒表交给队员'},
    {...base, passage: 'target', kind: 'take', actor: '队员', to: '教练', quote: '队员把秒表交回教练手里'},
    {...base, passage: 'target', kind: 'use', actor: '教练', to: '', quote: '教练用它计时'},
  ]}, sources);
  assert.deepEqual(result.findings, []);
  assert.equal(result.repaired.direction, 1);
});

test('事后补叙的归还排在同段其他事件之前，同一句里的“早已”才算补叙', () => {
  const sources = [{id: 'original-1', label: '前文', text: '采购员把发票交给会计。'},
    {id: 'target', label: '待查', text: '采购员把手里的发票放进抽屉。会计事后说明：他早已把那张发票退还给采购员。'}];
  const base = {item: '发票', plural_hint: false, from: ''};
  const events = [
    {...base, passage: 'original-1', kind: 'give', actor: '采购员', to: '会计', quote: '采购员把发票交给会计'},
    {...base, passage: 'target', kind: 'holds', actor: '采购员', to: '', quote: '采购员把手里的发票放进抽屉'},
    {...base, passage: 'target', kind: 'give', actor: '会计', to: '采购员', quote: '他早已把那张发票退还给采购员'},
  ];
  assert.deepEqual(checkCustodySources({events}, sources).findings, []);
  // 没有补叙标记时，同样的两句按正文顺序处理，仍只是证据不足
  const plain = structuredClone(sources);
  plain[1].text = '采购员把手里的发票放进抽屉。会计事后说明：他把那张发票退还给采购员。';
  const noMarker = events.map(e => (e.kind === 'give' && e.passage === 'target'
    ? {...e, quote: '他把那张发票退还给采购员'} : e));
  assert.equal(checkCustodySources({events: noMarker}, plain).findings[0].certainty, 'uncertain');
});

test('证据不足会区分时间间隔、身份不明、远距线索与证明条件', () => {
  assert.equal(explainCustodyUncertainty({afterGap: true}, event('use', simultaneous), true, 2).kind, 'time_gap');
  assert.equal(explainCustodyUncertainty({afterGap: false, holder: '?'}, event('use', simultaneous), true, 2).kind, 'identity');
  assert.equal(explainCustodyUncertainty({afterGap: false, holder: '守门人'}, event('use', simultaneous), false, 9).kind, 'evidence_distance');
  assert.equal(explainCustodyUncertainty({afterGap: false, holder: '守门人'}, event('use', simultaneous), false, 9).evidence_span, undefined);
  assert.equal(explainCustodyUncertainty({afterGap: false, holder: null}, event('use', simultaneous), true, 1).kind, 'retrieval_evidence');
  assert.equal(explainCustodyUncertainty({afterGap: false, holder: '守门人'}, event('use', simultaneous), true, 1).kind, 'proof_conditions');
});

test('远距候选保留相隔章数，不改变其待复核标签', () => {
  const {findings} = checkCustodySources({events: [give, event('use', simultaneous)]}, [
    {id: 'original-1', label: '第 1 章', text: `${prior}。`},
    {id: 'original-2', label: '第 2 章', text: '无人再提起蓝伞。'},
    {id: 'original-3', label: '第 3 章', text: '守门人始终没有取回。'},
    {id: 'target', label: '待检查章', text: simultaneous},
  ]);
  assert.equal(findings[0].certainty, 'uncertain');
  assert.equal(findings[0].uncertainty_kind, 'evidence_distance');
  assert.equal(findings[0].evidence_span, 3);
  assert.match(findings[0].reason, /相隔 3 章/);
});

test('“同时”也算同时标记，但中间夹着其他叙述就不升级', () => {
  const held = '讲解员手中的匣子里一直锁着唯一的铜像';
  const used = '摄影师在门外拿着同一尊铜像';
  const events = [{passage: 'target', kind: 'holds', item: '铜像', actor: '讲解员', to: '', from: '', plural_hint: false, quote: held},
    {passage: 'target', kind: 'use', item: '铜像', actor: '摄影师', to: '', from: '', plural_hint: false, quote: used}];
  const run = text => checkCustodySources({events}, [{id: 'target', label: '待查', text}]);
  assert.equal(run(`${held}。同时，${used}。`).findings[0].certainty, 'conflict');
  assert.equal(run(`${held}。同时，馆内响起了广播。${used}。`).findings[0].certainty, 'uncertain');
});

test('原句有给予动词时，被标成 take 且方向颠倒的事件按 give 处理；真正的取回不受影响', () => {
  const sources = [{id: 'original-1', label: '前文', text: '教练把秒表交给队员。'},
    {id: 'target', label: '待查', text: '队员把秒表交回教练手里。教练用它给跑道计时。'}];
  const base = {item: '秒表', plural_hint: false};
  const events = [
    {...base, passage: 'original-1', kind: 'give', actor: '教练', to: '队员', from: '', quote: '教练把秒表交给队员'},
    {...base, passage: 'target', kind: 'take', actor: '队员', to: '', from: '教练', quote: '队员把秒表交回教练手里'},
    {...base, passage: 'target', kind: 'use', actor: '教练', to: '', from: '', quote: '教练用它给跑道计时'},
  ];
  const result = checkCustodySources({events}, sources);
  assert.deepEqual(result.findings, []);
  assert.equal(result.repaired.direction, 1);
  // 真正的“要回”没有给予动词，保持 take
  const real = [{id: 'original-1', label: '前文', text: '教练把秒表交给队员。'},
    {id: 'target', label: '待查', text: '教练从队员手里要回了秒表。教练用它给跑道计时。'}];
  const take = [events[0], {...base, passage: 'target', kind: 'take', actor: '教练', to: '', from: '队员', quote: '教练从队员手里要回了秒表'}, events[2]];
  const back = checkCustodySources({events: take}, real);
  assert.deepEqual(back.findings, []);
  assert.equal(back.repaired.direction, 0);
});

test('“归还给X”且 actor 就是 X 时，模型标的 take 本来就对，不能被改成 give', () => {
  const sources = [{id: 'original-1', label: '前文', text: '陶师把量杯交给同伴。'},
    {id: 'target', label: '待查', text: '陶师把手里的量杯放到桌上。同伴说：他先前已把量杯归还给陶师。'}];
  const base = {item: '量杯', plural_hint: false};
  const result = checkCustodySources({events: [
    {...base, passage: 'original-1', kind: 'give', actor: '陶师', to: '同伴', from: '', quote: '陶师把量杯交给同伴'},
    {...base, passage: 'target', kind: 'holds', actor: '陶师', to: '', from: '', quote: '陶师把手里的量杯放到桌上'},
    {...base, passage: 'target', kind: 'take', actor: '陶师', to: '', from: '同伴', quote: '他先前已把量杯归还给陶师'},
  ]}, sources);
  assert.deepEqual(result.findings, []);
  assert.equal(result.repaired.direction, 0);
});

test('断点只保存校验通过的批次，下次补齐后重新汇总', async () => {
  const {checkCustodyBatches} = await import('../src/custody-check.js');
  const sources = [
    {id: 'original-1', label: '前文', text: `${prior}。`},
    {id: 'target', label: '目标章', text: '旅人撑开蓝伞。'},
  ];
  const batches = sources.map(source => [{...source, sourceId: source.id, offset: 0}]);
  const saved = new Map();
  const checkpoint = {load: index => saved.get(index), save: (index, raw) => saved.set(index, raw)};
  const options = {checkpoint, check() {}, progress() {}};
  const first = await checkCustodyBatches(sources, batches, {...options, extract: batch => {
    if (batch === batches[1]) throw new Error('模型 API 返回 429：不能显示的详情');
    return {events: [give]};
  }});
  assert.equal(first.incomplete, true);
  assert.equal(first.coverage.checked, 1);
  assert.equal(first.coverage.failed[0].reason, '接口 HTTP 429');
  assert.deepEqual([...saved.keys()], [0]);
  const calls = [];
  const second = await checkCustodyBatches(sources, batches, {...options, extract: batch => {
    calls.push(batch[0].id);
    return {events: [event('use', '旅人撑开蓝伞')]};
  }});
  assert.deepEqual(calls, ['target']);
  assert.equal(second.coverage.reused, 1);
  assert.equal(second.incomplete, false);
  assert.equal(second.findings[0].evidence_quote, prior);
});


test('抽取引用校验失败后做一次定向纠错，第二次通过才接受并写检查点', async () => {
  const {checkCustodyBatches, custodyRepairPrompt} = await import('../src/custody-check.js');
  const text = `${retained}。${simultaneous}。`;
  const sources = [{id: 'target', text}];
  const batches = [[{id: 'target', sourceId: 'target', offset: 0, text}]];
  const calls = [];
  const saved = [];
  const good = {events: [event('holds', retained, {actor: '守门人', passage: 'target', sentence: 0}),
    event('use', simultaneous, {passage: 'target', sentence: 1})]};
  const bad = {events: [event('use', '不存在的引文', {passage: 'target', sentence: 0})]};
  const report = await checkCustodyBatches(sources, batches, {
    check() {}, progress() {},
    requireSentence: true,
    checkpoint: {async load() { return null; }, async save(_i, raw) { saved.push(raw); }},
    extract: async (batch, repair) => {
      calls.push(repair || null);
      return calls.length === 1 ? bad : good;
    },
  });
  assert.equal(calls.length, 2);
  assert.equal(calls[0], null);
  assert.equal(calls[1].diagnosis.issues[0].code, 'quote_not_found');
  assert.match(custodyRepairPrompt(batches[0], calls[1].diagnosis), /repair_custody_events/);
  assert.equal(report.incomplete, false);
  assert.equal(report.findings.length, 1);
  assert.deepEqual(saved, [good]);
});

test('两次校验都失败不保存未校验结果，且不再进入通用重试', async () => {
  const {checkCustodyBatches} = await import('../src/custody-check.js');
  const text = `${retained}。`;
  const sources = [{id: 'target', text}];
  const batches = [[{id: 'target', sourceId: 'target', offset: 0, text}]];
  const bad = {events: [event('use', '不存在的引文', {passage: 'target', sentence: 0})]};
  let calls = 0;
  let saves = 0;
  const report = await checkCustodyBatches(sources, batches, {
    check() {}, progress() {}, retries: 3, requireSentence: true,
    checkpoint: {async load() { return null; }, async save() { saves += 1; }},
    extract: async () => { calls += 1; return bad; },
  });
  assert.equal(calls, 2);
  assert.equal(saves, 0);
  assert.equal(report.incomplete, true);
  assert.equal(report.coverage.failed[0].reason, '事件引用无法定位');
});

test('严格路径拒绝非整数 sentence，旧路径保持兼容', async () => {
  const {locateEvents} = await import('../src/custody-check.js');
  const sources = [{id: 'target', text: `${retained}。`}];
  const raw = {events: [event('holds', retained, {passage: 'target', sentence: 0})]};
  assert.equal(locateEvents(raw, sources, {requireSentence: true}).invalid, undefined);
  for (const sentence of ['0', 0.5, -1, null]) {
    const bad = {events: [{...raw.events[0], sentence}]};
    assert.equal(locateEvents(bad, sources, {requireSentence: true}).invalid, '事件结构无效');
    assert.equal(locateEvents(bad, sources).invalid, undefined);
  }
});

test('严格抽取拒绝跨段猜位置，纠错调用失败也不再通用重试', async () => {
  const {locateEvents, checkCustodyBatches} = await import('../src/custody-check.js');
  const batch = ['甲拿蓝伞。', '乙撑蓝伞。'].map((text, i) => ({id: String(i), sourceId: String(i), offset: 0, text}));
  for (const sentence of [0, 99]) {
    const raw = {events: [event('use', '乙撑蓝伞', {passage: '0', sentence})]};
    const result = locateEvents(raw, batch, {requireSentence: true});
    assert.equal(result.invalid, '事件引用无法定位');
    assert.equal(result.diagnosis.issues[0].code, 'wrong_passage');
  }
  let calls = 0;
  const report = await checkCustodyBatches(batch, [batch], {requireSentence: true, retries: 3, check() {}, progress() {},
    extract(_, repair) { calls++; if (repair) throw Error('模型 API 返回 503'); return {}; }});
  assert.equal(calls, 2);
  assert.equal(report.incomplete, true);
});

test('编号与引文不符时，保存后续跑仍保留冲突标志', async () => {
  const {attachItemMetadata} = await import('../src/custody-check.js');
  for (const quote of ['甲拿着蓝伞', '甲拿着编号 XYZ 的蓝伞']) {
    const row = attachItemMetadata({item: '编号 ABC 的蓝伞', quote});
    assert.equal(row.serial, null);
    assert.deepEqual(attachItemMetadata(JSON.parse(JSON.stringify(row))), row);
  }
});
