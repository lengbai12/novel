import test from 'node:test';
import assert from 'node:assert/strict';
import {reviewDistantCandidates} from '../src/custody-review.js';
import {searchCustodySources} from '../src/custody-check.js';

const first = '旅人把唯一一把蓝伞交给守门人';
const bridge = '钟响时守门人仍在塔中握着蓝伞';
const use = '钟响时旅人在码头撑开蓝伞';
const sources = [first, `不相关的段落。风起了。${bridge}。雨落了。`, '空巷。', use]
  .map((text,i)=>({id:i===3?'target':`if-${i+1}`,label:`第${i+1}章`,text}));
const extract = batch => ({events:batch.flatMap(({id:passage,text})=>[first,use].filter(q=>text.includes(q)).map(quote=>({
  passage,quote,kind:quote===first?'give':'use',actor:'旅人',item:'蓝伞',to:quote===first?'守门人':'',from:'',plural_hint:false,
})))});
const search = () => searchCustodySources(sources,12000,{check(){}, progress(){},extract});
const answer = {id:1,verdict:'conflict',identity_match:true,time_overlap:true,source_id:'if-2',evidence_quote:bridge,reason:'钟响时两人分别持有同一把伞'};
const mock = (...findings) => ({generate:async()=>({content:JSON.stringify({findings})})});

test('初次交出与否定归还不能解释变化，立刻拿起不能证明时点重叠', async () => {
  const report = await search();
  const result = await reviewDistantCandidates(mock({...answer, verdict:'ok', source_id:'if-1', evidence_quote:first}), report, sources);
  assert.equal(result.findings[0].certainty, 'uncertain');
  assert.equal(result.explained.length, 0);
  for (const [quote, verdict] of [['守门人没有归还蓝伞', 'ok'], ['守门人立刻拿起蓝伞', 'conflict']]) {
    const changed = sources.map(s => ({...s,text:s.text.replace(bridge,quote)}));
    const fresh = await searchCustodySources(changed,12000,{check(){},progress(){},extract});
    const checked = await reviewDistantCandidates(mock({...answer,verdict,evidence_quote:quote}),fresh,changed);
    assert.equal(checked.findings[0].certainty, 'uncertain');
    assert.equal(checked.findings[0].reviewed, true);
  }
});

test('回查能引用中段原句，定位到原章，复核前后快照隔离',async()=>{
  const report=await search();
  let prompt;
  const ctx={generate:async (_,body)=>{prompt=body;return mock(answer).generate();}};
  const result=await reviewDistantCandidates(ctx,report,sources);
  assert.match(prompt,/钟响时守门人/);
  assert.doesNotMatch(prompt,/不相关的段落|空巷/);
  assert.equal(report.findings[0].certainty,'uncertain');
  assert.equal(result.findings[0].certainty,'conflict');
  assert.equal(result.findings[0].evidence_offset,sources[1].text.indexOf(bridge));
  assert.equal(result.findings[0].evidence_span,2);
  assert.equal(result.findings[0].original_span,3);
  assert.equal(result.findings[0].uncertainty_kind,undefined);
});

test('仅有同一物品而无同时证据，不升级；合理变化保留解释和引用',async()=>{
  const report=await search();
  const result=await reviewDistantCandidates(mock({...answer,time_overlap:false}),report,sources);
  assert.equal(result.findings[0].certainty,'uncertain');
  const returned = '守门人已把蓝伞交还旅人';
  const updated = sources.map(s=>({...s,text:s.text.replace(bridge,returned)}));
  const fresh=await searchCustodySources(updated,12000,{check(){},progress(){},extract});
  const resolved=await reviewDistantCandidates(mock({...answer,verdict:'ok',reason:'已归还',evidence_quote:returned}),fresh,updated);
  assert.equal(resolved.findings.length,0);
  assert.match(resolved.explained[0].reason,/已归还/);
  assert.equal(resolved.explained[0].evidence_quote,returned);
});

test('未发送的引用、越界 ID、遗漏、重复及请求失败均保留原始线索',async()=>{
  const report=await search();
  for(const ctx of [mock({...answer,evidence_quote:'不相关的段落'}),mock({...answer,id:2}),mock(),mock(answer,answer),
    {generate(){throw Error('HTTP 503');}}]) {
    const result=await reviewDistantCandidates(ctx,report,sources);
    assert.match(result.review_note,/失败/);
    assert.deepEqual(result.findings,report.findings);
  }
});

test('缺批、同章和超出预算时不额外调用，主动取消不吞掉',async()=>{
  const report=await search();
  let calls=0;
  const ctx={generate(){calls++;throw Error('abort');}};
  for(const args of [{incomplete:true},{findings:[{...report.findings[0],evidence_span:0}]},
    {review_sources:[{text:'长'.repeat(12000)}]}]) await reviewDistantCandidates(ctx,{...report,...args},sources);
  assert.equal(calls,0);
  await assert.rejects(reviewDistantCandidates({...ctx,check(){throw Error('取消');}},report,sources),/取消/);
});

test('复核按每批 4 条循环处理全部候选，预算不足标记 review_failed', async () => {
  const targetText = sources.at(-1).text;
  const item = id => ({id, item: '蓝伞', category: 'custody', certainty: 'uncertain',
    uncertainty_kind: 'time_gap', evidence_span: 2, target_quote: use,
    target_offset: targetText.indexOf(use), source_id: 'if-2', source_label: '第2章',
    evidence_quote: bridge, reason: '待核对'});
  const report = {findings: [1, 2, 3, 4, 5].map(item), review_sources: [{...sources[1], offset: 0}]};
  let calls = 0;
  const ctx = {generate: async (_system, prompt) => {
    calls += 1;
    const {pairs} = JSON.parse(prompt);
    return {content: JSON.stringify({findings: pairs.map(pair => ({...answer, id: pair.id,
      source_id: 'if-2', evidence_quote: bridge}))})};
  }};
  const reviewed = await reviewDistantCandidates(ctx, report, sources);
  assert.equal(calls, 2);
  assert.equal(reviewed.review_failed, undefined);
  assert.equal(reviewed.findings.length, 5);
  assert.ok(reviewed.findings.every(item => item.reviewed));
  const budget = await reviewDistantCandidates(ctx, {...report, review_sources: []}, sources);
  assert.equal(budget.review_failed, true);
  assert.equal(budget.review_error, 'budget');
});

test('复核网络错误与 HTTP 5xx 归类为 network，普通校验错误归类为 invalid', async () => {
  const report = await search();
  const network = await reviewDistantCandidates({generate(){throw Error('无法调用模型 API：TypeError: Failed to fetch');}}, report, sources);
  assert.equal(network.review_error, 'network');
  const http = await reviewDistantCandidates({generate(){throw Error('模型 API 返回 503：繁忙');}}, report, sources);
  assert.equal(http.review_error, 'network');
  const invalid = await reviewDistantCandidates(mock({...answer, evidence_quote: '不存在的引文'}), report, sources);
  assert.equal(invalid.review_error, 'invalid');
});

test('同章线索不误报为远距，没命中前文与未抽取到具名物品分别提示', async () => {
  const run = input => searchCustodySources(input,12000,{check(){},progress(){},extract});
  const local = await run([{id:'target',text:`${first}。\n${use}。`}]);
  assert.equal(local.findings[0].distance_layer, 'D1');
  assert.equal(local.findings[0].uncertainty_kind, 'proof_conditions');
  assert.match((await run(sources.slice(-2))).search_note, /前文未命中/);
  assert.match((await run([{id:'target',text:'没有物品。'}])).search_note, /未提取到/);
});

test('时间间隔候选也可送检，但仅引用交出动作不能升级',async()=>{
  const report=await search();
  report.findings[0].uncertainty_kind='time_gap';
  const result=await reviewDistantCandidates(mock({...answer,source_id:'if-1',evidence_quote:first}),report,sources);
  assert.equal(result.findings[0].reviewed,true);
  assert.equal(result.findings[0].certainty,'uncertain');
});

test('明确的口语别称可召回远章，但不自动合并持有人', async()=>{
  const input = sources.map(s=>({...s,text:s.text.replace(first,`${first}，他们平常叫它小蓝`).replace(bridge,'守门人拿着小蓝')}));
  const report=await searchCustodySources(input,12000,{check(){},progress(){},extract});
  assert.ok(report.review_sources.some(s=>s.id==='if-2'&&s.text.includes('小蓝')));
});

test('批次失败能区分超时、格式错误、错误引用和歧义引用',async()=>{
  for(const [failure,reason] of [[new DOMException('超时','TimeoutError'),'单批请求超时'],[new SyntaxError(),'响应不是有效 JSON'],
    [{events:[{passage:'target',kind:'bad'}]},'事件结构无效'],
    [{events:[{passage:'target',kind:'use',item:'伞',actor:'甲',quote:'错误引文'}]},'事件引用无法定位'],
    [{events:[{passage:'target',kind:'use',item:'伞',actor:'甲',quote:'甲举伞',to:'',from:'',plural_hint:false}]},'事件引用位置不唯一']]) {
    const report=await searchCustodySources([{id:'target',text:'甲举伞。甲举伞。'}],12000,{check(){},progress(){},extract(){
      if(failure instanceof Error) throw failure;
      return failure;
    }});
    assert.equal(report.coverage.failed[0].reason,reason);
  }
});

test('刻字名与省略写法在检索中对应；乙字持有不能升级为甲字冲突',async()=>{
  const item = '刻有甲字的木牌';
  const deposit = `小何把${item}交给小林`;
  const action = `开场时小何举起${item}`;
  const state = '开场时小林仍握着甲字木牌';
  const other = '开场时小林仍握着乙字木牌';
  const input = [deposit,`${state}。${other}。`,'室外有风。',action].map((text,i)=>({...sources[i],text}));
  const report=await searchCustodySources(input,12000,{check(){},progress(){},extract:batch=>({events:batch.flatMap(part=>
    [deposit,action].filter(q=>part.text.includes(q)).map(quote=>({passage:part.id,quote,item,actor:'小何',
      kind:quote===action?'use':'give',from:'',to:quote===action?'':'小林',plural_hint:true})))})});
  assert.ok(report.review_sources.some(s=>s.text.includes(state)));
  assert.equal(report.findings[0].uncertainty_kind,'identity');
  const review = quote=>reviewDistantCandidates(mock({...answer,evidence_quote:quote}),report,input);
  assert.equal((await review(state)).findings[0].certainty,'conflict');
  assert.equal((await review(other)).findings[0].certainty,'uncertain');
  assert.equal((await review(`${state}。${other}`)).findings[0].certainty,'uncertain');
});


test('复核校验失败后对同一批做一次定向纠错，成功时应用结果', async () => {
  const report = await search();
  const prompts = [];
  const ctx = {generate: async (_system, prompt) => {
    prompts.push(JSON.parse(prompt));
    if (prompts.length === 1) return {content: JSON.stringify({findings: [{...answer, evidence_quote: '不存在的引文'}]})};
    return {content: JSON.stringify({findings: [answer]})};
  }};
  const result = await reviewDistantCandidates(ctx, report, sources);
  assert.equal(prompts.length, 2);
  assert.equal(prompts[1].task, 'repair_custody_review');
  assert.deepEqual(prompts[1].pairs, prompts[0].pairs);
  assert.deepEqual(prompts[1].related, prompts[0].related);
  assert.equal(result.review_failed, undefined);
  assert.equal(result.findings[0].certainty, 'conflict');
});

test('复核回答不是 JSON 时只纠正一次', async () => {
  let calls = 0;
  const result = await reviewDistantCandidates({generate: async () => ++calls === 1
    ? {content: 'not-json'} : mock(answer).generate()}, await search(), sources);
  assert.equal(calls, 2);
  assert.equal(result.findings[0].reviewed, true);
});

test('复核纠错后仍失败只调用两次且不修改原始候选', async () => {
  const report = await search();
  const snapshot = JSON.stringify(report.findings);
  let calls = 0;
  const ctx = {generate: async () => { calls += 1; return {content: JSON.stringify({findings: [{...answer, evidence_quote: '不存在的引文'}]})}; }};
  const result = await reviewDistantCandidates(ctx, report, sources);
  assert.equal(calls, 2);
  assert.equal(result.review_failed, true);
  assert.equal(result.review_error, 'invalid');
  assert.equal(JSON.stringify(report.findings), snapshot);
  assert.equal(result.findings[0].reviewed, undefined);
});


test('预算裁剪后只允许引用本批实际发送的前文选段', async () => {
  const report = await search();
  const sourceId = report.findings[0].source_id;
  const excluded = sourceId === 'if-1' ? 'if-2' : 'if-1';
  const padded = {id: excluded, offset: 0, text: '填充'.repeat(12000)};
  const needed = {id: sourceId, offset: 0, text: sources.find(item => item.id === sourceId).text};
  const limited = {...report, review_sources: [needed, padded]};
  const seen = [];
  let calls = 0;
  const ctx = {generate: async (_system, prompt) => {
    calls += 1;
    const parsed = JSON.parse(prompt);
    seen.push(parsed.related.map(source => source.id));
    const quote = sourceId === 'if-1' ? first : bridge;
    const otherQuote = excluded === 'if-1' ? first : bridge;
    return {content: JSON.stringify({findings: [{...answer, source_id: excluded, evidence_quote: otherQuote}]})};
  }};
  const result = await reviewDistantCandidates(ctx, limited, sources);
  assert.deepEqual(seen[0], [sourceId]);
  assert.equal(calls, 2);
  assert.equal(result.review_failed, true);
  assert.equal(result.review_error, 'invalid');
  assert.equal(result.review_sources.length, 2);
  let okCalls = 0;
  const okCtx = {generate: async (_system, prompt) => {
    okCalls += 1;
    assert.deepEqual(JSON.parse(prompt).related.map(source => source.id), [sourceId]);
    const quote = sourceId === 'if-1' ? first : bridge;
    return {content: JSON.stringify({findings: [{...answer, source_id: sourceId, evidence_quote: quote}]})};
  }};
  const okResult = await reviewDistantCandidates(okCtx, limited, sources);
  assert.equal(okCalls, 1);
  assert.equal(okResult.review_failed, undefined);
  assert.equal(okResult.review_sources.length, 2);
});
