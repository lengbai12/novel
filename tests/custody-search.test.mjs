import test from 'node:test';
import assert from 'node:assert/strict';
import {checkSources} from '../src/consistency.js';
import {batchCustodySources, checkCustodyBatches, searchCustodySources} from '../src/custody-check.js';

const original = (number, text) => ({number, title: `原作 ${number}`, text});
const saved = (number, text) => ({number, title: `支线 ${number}`, text});
const event = (kind, item, actor, quote, fields = {}) => ({kind, item, actor, quote, from: '', to: '', plural_hint: false, ...fields});
const none = () => {};
function mock(events, calls = []) {
  return batch => {
    calls.push(batch);
    return {events: batch.flatMap(part => events.filter(e => part.text.includes(e.quote)).map(e => ({...e, passage: part.id})))};
  };
}
const run = (sources, extract, options = {}) => searchCustodySources(sources, 12000, {check: none, progress: none, extract, ...options});

test('编号+名称的抽取写法与简称对齐，但不合并普通同名物品', async () => {
  const deposit = event('give', '提线木偶', '叮咚', '叮咚将提线木偶交给庆尘', {to: '庆尘'});
  const use = event('holds', '透明禁忌物ACE－019，提线木偶', '李叔同', '李叔同抬手看向自己手腕上透明禁忌物ACE－019，提线木偶');
  const sources = checkSources([original(1, `${deposit.quote}。`)], [], 1, 1, `${use.quote}。`);
  const result = await run(sources, mock([deposit, use]));
  assert.equal(result.findings[0]?.item, '提线木偶');
  assert.equal(result.findings[0]?.source_id, 'original-1');
  assert.equal(result.findings[0]?.certainty, 'uncertain');
  const {canonicalItemName} = await import('../src/custody-events.js');
  assert.equal(canonicalItemName('禁忌物ACE－002天地棋盘'), '天地棋盘');
  assert.equal(canonicalItemName('红伞'), '红伞');
  assert.equal(canonicalItemName('蓝伞'), '蓝伞');
  assert.equal(canonicalItemName('手机，备用'), '手机，备用');
});

const deposit = event('give', '银印', '许柠', '许柠把银印交给巡夜人', {to: '巡夜人'});
const use = event('use', '银印', '许柠', '许柠用银印封缄密信');

test('跨远章找状态但不发送无关段或分叉后原作；与全文对照命中相同的两处', async () => {
  const history = `河面浮着薄雾。${'木船沿着堤岸漂过。'.repeat(300)}\n\n渡口人声嘈杂。${deposit.quote}。门外还在下雨。`;
  const target = `密信\n\n许柠挑开灯罩。${use.quote}。`;
  const future = '分叉后作废：许柠从巡夜人手中要回银印。';
  const sources = checkSources([original(1, history), original(2, '东街铺满落叶。'), original(3, future)],
    [saved(1, '屋梁偶尔有轻响。'), saved(30, '较晚的 IF 不可用：许柠找回银印。')], 2, 20, target);
  const calls = [];
  const found = await run(sources, mock([deposit, use], calls));
  const baseline = await checkCustodyBatches(sources, batchCustodySources(sources, 12000), {check: none, progress: none, extract: mock([deposit, use])});
  assert.deepEqual(found.findings, baseline.findings);
  assert.deepEqual(found.coverage, {total: 2, failed: [], historyMatched: 1, historyTotal: 3, checked: 2, reused: 0, cacheErrors: 0});
  const [item] = found.findings;
  assert.equal(item.certainty, 'uncertain');
  assert.equal(item.source_id, 'original-1');
  assert.equal(history.slice(item.evidence_offset, item.evidence_offset + item.evidence_quote.length), deposit.quote);
  assert.equal(target.slice(item.target_offset, item.target_offset + item.target_quote.length), use.quote);
  assert.equal(calls[0][0].sourceId, 'target');
  const context = calls[1][0].text;
  assert.match(context, /渡口人声嘈杂。.*门外还在下雨/);
  assert.doesNotMatch(JSON.stringify(calls), /沿着堤岸|分叉后作废|较晚的 IF|东街铺满落叶/);
});

test('明确别名可追溯，同名但不同的物品不覆盖旧状态', async () => {
  const replica = event('holds', '备用银印', '许柠', '许柠带着备用银印', {plural_hint: true});
  const aliasUse = event('use', '鸥纹章', '许柠', '许柠用鸥纹章封缄密信');
  const sources = checkSources([original(1, `档案里写道：“银印”也叫“鸥纹章”。${deposit.quote}。`)],
    [saved(1, `${replica.quote}。`)], 1, 2, `${aliasUse.quote}。`);
  const result = await run(sources, mock([replica, aliasUse, deposit]));
  assert.equal(result.findings[0]?.evidence_quote, deposit.quote);
  assert.equal(result.findings[0].certainty, 'uncertain');
  const noAlias = checkSources([original(1, `他梦见“银印”也叫“鸥纹章”。${deposit.quote}。`)], [], 1, 2, `${aliasUse.quote}。`);
  assert.deepEqual((await run(noAlias, mock([aliasUse, deposit]))).findings, []);
});

test('已经写出的归还不会误报，回忆不改当前状态，时间跳跃不升级为冲突', async () => {
  const returned = event('give', '银印', '巡夜人', '巡夜人把银印还给许柠', {to: '许柠'});
  const flashback = event('holds', '银印', '许柠', '许柠握着银印');
  const jump = event('gap', '', '', '七天后');
  const history = [original(1, `${deposit.quote}。`)];
  const clean = await run(checkSources(history, [saved(1, `${returned.quote}。`)], 1, 2, `${use.quote}。`), mock([deposit, returned, use]));
  assert.deepEqual(clean.findings, []);
  const result = await run(checkSources(history, [saved(1, `巡夜人回忆起当年${flashback.quote}。`)], 1, 2, `${jump.quote}，${use.quote}。`),
    mock([deposit, flashback, jump, use]));
  assert.equal(result.findings[0]?.evidence_quote, deposit.quote);
  assert.equal(result.findings[0].certainty, 'uncertain');
});

test('目标句后文不能当更早的依据，也不能补齐更早的代词', async () => {
  const unnamed = event('use', '银印', '许柠', '许柠拿它封好了信');
  const later = event('give', '银印', '巡夜人', '巡夜人早已把银印还给许柠', {to: '许柠'});
  const history = [original(1, `${deposit.quote}。`)];
  const first = await run(checkSources(history, [], 1, 2, `${unnamed.quote}。${later.quote}。`), mock([unnamed, later, deposit]));
  assert.equal(first.coverage.historyMatched, 0);
  assert.deepEqual(first.findings, []);
  const second = await run(checkSources(history, [], 1, 2, `${use.quote}。${later.quote}。`), mock([use, later, deposit]));
  assert.equal(second.findings[0]?.evidence_quote, deposit.quote);
});

test('同章明确互斥仍能报警；候选批次失败不得给出物品结论', async () => {
  const maintained = event('holds', '银印', '巡夜人', '巡夜人始终把唯一的银印锁在柜里');
  const duplicateUse = event('use', '银印', '许柠', '同一时刻，许柠用同一枚银印盖章');
  const result = await run(checkSources([], [], 1, 1, `${maintained.quote}。${duplicateUse.quote}。`), mock([duplicateUse, maintained]));
  assert.equal(result.findings[0]?.certainty, 'conflict');
  const sources = checkSources([original(1, `${deposit.quote}。`)], [], 1, 1, `${use.quote}。`);
  const extract = mock([deposit, use]);
  const failed = await run(sources, batch => {
    if (batch[0].sourceId !== 'target') throw Error('模型 API 返回 429：不公开');
    return extract(batch);
  });
  assert.equal(failed.incomplete, true);
  assert.deepEqual(failed.findings, []);
  assert.deepEqual(failed.coverage.failed, [{batch: 2, sources: ['original-1'], reason: '接口 HTTP 429'}]);
});

test('批次瞬态失败可重试，重试成功后不把整体标为未完成', async () => {
  const sources = checkSources([original(1, `${deposit.quote}。`)], [], 1, 1, `${use.quote}。`);
  const extract = mock([deposit, use]);
  let failures = 0;
  const result = await run(sources, batch => {
    if (batch[0].sourceId !== 'target' && failures === 0) { failures += 1; throw Error('模拟瞬态失败'); }
    return extract(batch);
  }, {retries: 1});
  assert.equal(result.incomplete, false);
  assert.equal(result.coverage.failed.length, 0);
  assert.equal(result.findings[0]?.certainty, 'uncertain');
});

test('同一引用被抽成持有和使用时，只判断一次，不先覆盖原持有人', async () => {
  const held = event('holds', '银印', '巡夜人', '巡夜人始终把唯一的银印锁在柜里');
  const used = event('use', '银印', '许柠', '许柠用同一枚银印盖章');
  const sources = checkSources([], [], 1, 1, `${held.quote}。同时，${used.quote}。`);
  const copy = {...used, kind: 'holds'};
  for (const duplicates of [[copy, used], [used, copy]]) {
    const {findings} = await run(sources, mock([held, ...duplicates]));
    assert.deepEqual(findings.map(f => [f.certainty, f.evidence_quote, f.target_quote]), [['conflict', held.quote, `同时，${used.quote}`]]);
  }
  const plural = await run(sources, mock([held, {...copy, plural_hint: true}, used]));
  assert.deepEqual(plural.findings.map(f => f.certainty), ['uncertain']);
});

test('跨章只在原文日期和时刻都相同时升级，双端引用带上时间锚', async () => {
  const held = event('holds', '银印', '巡夜人', '巡夜人仍把唯一一枚银印锁在柜里');
  const used = event('use', '银印', '许柠', '许柠用同一枚银印盖章');
  const text = `2028年5月7日 23:00，${held.quote}。`;
  const history = [original(1, text)];
  const target = `2028年5月7日 23:00，${used.quote}。`;
  const {findings} = await run(checkSources(history, [], 1, 1, target), mock([held, used]));
  assert.deepEqual(findings.map(f => [f.certainty, f.source_id, f.evidence_quote, f.evidence_offset, f.target_quote, f.target_offset]),
    [['conflict', 'original-1', text.slice(0, -1), 0, target.slice(0, -1), 0]]);
  const negatives = [
    [history, [], `二十二点整，${used.quote}。`],
    [[original(1, `${text}街上传来钟声。`)], [], target],
    [[original(1, `2028年5月7日 23:00，巡夜人仍握着唯一的银印。`)], [], target,
      {...held, quote: '巡夜人仍握着唯一的银印'}],
    [history, [], `第二天。${target}`],
    [history, [], `次日二十三点整，${used.quote}。`],
    [[original(1, `2028年5月6日 23:00，${held.quote}。`)], [], target],
    [[original(1, `23:00，${held.quote}。`)], [], `23:00，${used.quote}。`],
    [history, [saved(1, '街上传来钟声。')], target],
    [history, [], `二十三点整，另一处，${used.quote}的副本。`],
    [history, [], `二十三点整，第二天的此刻，${used.quote}。`],
  ];
  for (const [originals, prior, body, retention = held] of negatives) {
    const report = await run(checkSources(originals, prior, 1, prior.length + 1, body), mock([retention, used]));
    assert.deepEqual(report.findings.map(f => f.certainty), ['uncertain'], body);
  }
  const ambiguous = {...used, quote: '许柠在同一条街上使用银印'};
  const ambiguousReport = await run(checkSources(history, [], 1, 1, `二十三点整，${ambiguous.quote}。`), mock([held, ambiguous]));
  assert.deepEqual(ambiguousReport.findings.map(f => f.certainty), ['uncertain']);
  const returned = event('give', '银印', '巡夜人', '巡夜人把银印还给许柠', {to: '许柠'});
  const report = await run(checkSources(history, [], 1, 1, `${returned.quote}。${target}`), mock([held, returned, used]));
  assert.deepEqual(report.findings, []);
});

test('命名事件全程与事件进行中才构成重叠，等名但换场或已经结束不升级', async () => {
  const held = event('holds', '铁徽', '库管', '库管把唯一一枚铁徽锁在箱内');
  const used = event('holds', '铁徽', '向导', '向导在桥头举起同一枚铁徽');
  const before = `整场校阅期间，${held.quote}`;
  const check = (when, gap = '') => run(checkSources([], [], 1, 1,
    `${before}。${gap}${when}，${used.quote}。`), mock([held, used]));
  const {findings} = await check('校阅尚未结束时');
  assert.deepEqual(findings.map(f => [f.certainty, f.evidence_quote, f.target_quote]),
    [['conflict', before, `校阅尚未结束时，${used.quote}`]]);
  for (const [when, gap] of [['校阅结束以后', ''], ['演练进行中时', ''], ['校阅仍在进行时', '第二场校阅开始了。']]) {
    assert.deepEqual((await check(when, gap)).findings.map(f => f.certainty), ['uncertain']);
  }
});

test('完整日期区间支持点落入和区间交叠；端点相接、异日和错误日期都不升级', async () => {
  const held = event('holds', '瓷瓶', '库管', '库管把唯一一只瓷瓶锁在箱内');
  const used = event('holds', '瓷瓶', '搬运工', '搬运工在码头拿着同一只瓷瓶');
  const before = '从2041年4月8日 08:00到2041年4月8日 09:00期间';
  const check = (when, interval = before) => run(checkSources([original(1, `${interval}，${held.quote}。`)], [], 1, 1,
    `${when}，${used.quote}。`), mock([held, used]));
  for (const when of ['2041-04-08 08:35', '从2041-04-08 08:40到2041-04-08 09:20期间']) {
    assert.deepEqual((await check(when)).findings.map(f => f.certainty), ['conflict']);
  }
  for (const when of ['2041年4月8日 09:00', '2041年4月9日 08:35', '从2041-04-08 09:00到2041-04-08 09:20期间']) {
    assert.deepEqual((await check(when)).findings.map(f => f.certainty), ['uncertain']);
  }
  assert.deepEqual((await check('2041-02-30 08:35', '从2041-02-30 08:00到2041-02-30 09:00期间'))
    .findings.map(f => f.certainty), ['uncertain']);
});

test('同一型号和编号才合并；编号不同、编号不在物品引文中或无法确认时间均不升级', async () => {
  const held = event('holds', '编号Ａ－０１的封签', '典守', '典守把编号Ａ－０１的封签锁在柜中');
  const tail = '，锁直到鸣笛结束都没有打开';
  const current = '鸣笛仍在响，商人握着序列号A-01的封签';
  const take = event('holds', '封签', '商人', current.split('，')[1]);
  const check = (body, e, lock = held.quote + tail, earlier = []) => run(checkSources([], [], 1, 1,
    `${lock}。${body}。`), mock([held, ...earlier, e]));
  const report = await check(current, take);
  assert.deepEqual(report.findings.map(f => [f.certainty, f.evidence_quote, f.target_quote]),
    [['conflict', held.quote + tail, current]]);
  for (const body of ['鸣笛仍在响，商人握着序列号A-02的封签', '鸣笛仍在响，商人握着封签',
    '鸣笛仍在响，商人在编号A-01的仓库握着封签']) {
    assert.deepEqual((await check(body, {...take, quote: body.split('，')[1]})).findings, []);
  }
  assert.deepEqual((await check(current, {...take, item: '编号A-02的封签'})).findings, []);
  assert.deepEqual((await check(current.replace('鸣笛仍在响', '鸣笛已经结束'), take)).findings.map(f => f.certainty), ['uncertain']);
  const handoff = event('give', '封签', '典守', '典守把封签交给商人', {to: '商人'});
  assert.deepEqual((await check(`${handoff.quote}。${current}`, take, held.quote + tail, [handoff])).findings, []);
});

test('后续同一人存放物品不覆盖交接证据，也不会让无衔接的用物升级', async () => {
  const stored = event('holds', '银印', '巡夜人', '巡夜人把银印锁进抽屉');
  const prior = `${deposit.quote}。${stored.quote}。`;
  const result = await run(checkSources([original(1, prior)], [], 1, 1, `${use.quote}。`), mock([deposit, stored, use]));
  assert.deepEqual(result.findings.map(f => [f.certainty, f.evidence_quote, f.evidence_offset]),
    [['uncertain', deposit.quote, 0]]);
});

test('短动作链不能证明状态重叠，明确交接则不报警', async () => {
  const held = event('holds', '铁钥匙', '门房', '铁钥匙仍挂在门房腰带上');
  const turn = event('use', '铁钥匙', '木匠', '又用铁钥匙转动门锁');
  const check = (body, events = [held, turn]) => run(checkSources([], [], 1, 1, body), mock(events));
  const prefix = `${held.quote}。`;
  const target = `木匠抬手敲了敲后门，${turn.quote}`;
  const report = await check(`${prefix}${target}。`);
  assert.deepEqual(report.findings.map(f => [f.certainty, f.evidence_quote, f.target_quote]),
    [['uncertain', held.quote, turn.quote]]);
  for (const body of [
    `${prefix}木匠抬手敲了敲后门，门房把钥匙递给他，${turn.quote}。`,
    `${prefix}木匠抬手敲了敲后门。两天后，${turn.quote}。`,
    `${prefix}\n木匠抬手敲了敲后门，${turn.quote}。`,
    `${prefix}木匠抬手敲了敲后门，${turn.quote}，用的是副本。`,
  ]) assert.deepEqual((await check(body)).findings.map(f => f.certainty), ['uncertain'], body);
  const handoff = event('give', '铁钥匙', '门房', '门房把钥匙递给木匠', {to: '木匠'});
  assert.deepEqual((await check(`${prefix}木匠敲了敲后门，${handoff.quote}，${turn.quote}。`, [held, handoff, turn])).findings, []);
});

test('交存后紧接出门只提示待核对；裸拿起不是归还', async () => {
  const pledge = event('give', '木笛', '白露', '白露把木笛寄存给戏院管事', {to: '戏院管事'});
  const stored = event('holds', '木笛', '戏院管事', '管事把木笛放进柜子');
  const played = event('use', '木笛', '白露', '在门外拿起了那支木笛');
  const prior = `${pledge.quote}。${stored.quote}`;
  const opening = `白露走出戏院，${played.quote}`;
  const check = (body, extra = [], prev = prior, events = [pledge, stored, played]) => run(
    checkSources([], [saved(1, `${prev}。`), ...extra], 1, extra.length + 2, `${body}。`), mock(events));
  assert.deepEqual((await check(opening)).findings.map(f => [f.certainty, f.source_id, f.evidence_quote, f.target_quote]),
    [['uncertain', 'if-1', pledge.quote, played.quote]]);
  const bareTake = {...played, kind: 'take', from: '戏院管事'};
  const bare = await check(opening, [], prior, [pledge, stored, bareTake]);
  assert.deepEqual(bare.findings.map(f => f.certainty), ['uncertain']);
  assert.deepEqual(bare.transitions, []);
  const sealed = event('holds', '木笛', '戏院管事', '戏院管事把唯一一支木笛始终锁在柜子里');
  const pickup = {...bareTake, quote: '白露在门口拿起了同一支木笛', from: ''};
  const overlap = await run(checkSources([], [], 1, 1, `${sealed.quote}。同一时刻，${pickup.quote}。`), mock([sealed, pickup]));
  assert.deepEqual(overlap.findings.map(f => [f.certainty, f.evidence_quote, f.target_quote]),
    [['conflict', sealed.quote, `同一时刻，${pickup.quote}`]]);
  for (const [body, extra] of [
    [`次日，${opening}`, []],
    [`白露走出客栈，${played.quote}`, []],
    [`${opening}，那是备用的`, []],
    [opening, [saved(2, '戏院已熄灯。')]],
  ]) assert.deepEqual((await check(body, extra)).findings.map(f => f.certainty), ['uncertain'], body);
  const returned = event('give', '木笛', '戏院管事', '管事在门口把木笛还给白露', {to: '白露'});
  const body = `白露走出戏院，${returned.quote}，${played.quote}`;
  assert.deepEqual((await check(body, [], prior, [pledge, stored, returned, played])).findings, []);
});
