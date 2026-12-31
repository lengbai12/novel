// 由 browser-integration.mjs 在隔离浏览器中执行；这里使用真实 store/engine/model。
async function scenarios() {
  const results = [];
  const ok = (condition, message) => { if (!condition) throw Error(message); };
  const engine = await import('/src/engine.js');
  const baseline = await import('/baseline/src/engine.js');
  const store = await import('/src/store.js');
  const model = {provider:'openai', api_url:'https://synthetic.invalid/v1', model:'mock', reasoning_effort:'none'};
  const source = '第一章 雨后\n\n旅人把蓝色雨伞交给守门人，推开院门，走进院子。';
  const prose = '合成修订正文\n\n' + '旅人撑开蓝色雨伞。' + '旅人走到石阶旁，向守门人询问屋主何时归来。守门人指着门边的时钟，让他在廊下等待。'.repeat(7);
  const branch = {id:'existing', book_id:'synthetic', title:'已有路线', fork_chapter:1,
    premise:'旅人与守门人交谈', style:'简洁叙述', chapter_words:400, outline:'交谈', created_at:'2026-01-01'};
  async function reset() {
    sessionStorage.clear();
    const data = Object.fromEntries(Object.keys(store.STORES).map(name => [name, []]));
    data.books = [{id:'synthetic', title:'合成验证小说', filename:'synthetic.txt', digest:'synthetic', created_at:'2026-01-01'}];
    data.chapters = [{book_id:'synthetic', number:1, title:'第一章 雨后', text:source}];
    data.memories = [{book_id:'synthetic', start:1, end:1, level:0, text:'旅人进入院子。'}];
    data.branches = [branch];
    await store.importData(JSON.stringify(data));
  }
  const options = {title:'新路线', fork_chapter:1, premise:'旅人与守门人交谈', style:'简洁', chapter_words:400, model};
  let mode = 'success', calls = [], blocked;
  const nativeFetch = window.fetch;
  const sse = (text, finish = 'stop', done = true) => new Response(
    `data: ${JSON.stringify({choices:[{delta:{content:text}, finish_reason:finish}]})}\n\n` + (done ? 'data: [DONE]\n\n' : ''));
  window.fetch = async (url, options) => {
    if (!String(url).startsWith('https://synthetic.invalid/')) return nativeFetch(url, options);
    const body = JSON.parse(options.body);
    const schema = body.response_format?.json_schema?.schema;
    const system = body.messages[0]?.content || '';
    const kind = schema?.properties?.steps || /"steps"/.test(system) ? 'outline'
      : schema?.properties?.summary || /"summary"/.test(system) ? 'summary'
      : schema?.properties?.findings || /"findings"/.test(system) ? 'review'
      : /"events"/.test(system) ? 'check' : 'prose';
    calls.push({kind, body});
    if (kind === 'check') {
      if (mode === 'scan-network-fail') throw new TypeError('Failed to fetch');
      const input=JSON.parse(body.messages.at(-1).content);
      const fullText = p => (p.sentences || [{index:0, text:p.text}]).map(s => s.text).join('');
      if (mode === 'scan-fail-one' && input.passages.some(p => fullText(p).includes('第二章 过桥'))) {
        return new Response('synthetic scan extraction error', {status: 500});
      }
      const event = (passage, sentence, kind, actor, quote, to = '') => ({passage, sentence, kind, actor, quote, to,
        item:'蓝色雨伞', from:'', plural_hint:false});
      const evidence = '旅人把蓝色雨伞交给守门人';
      const target = '旅人撑开蓝色雨伞';
      const sentenceOf = (p, quote) => {
        const list = p.sentences || [{index:0, text:p.text}];
        const found = list.find(s => s.text.includes(quote));
        return found ? found.index : undefined;
      };
      return sse(JSON.stringify({events: input.passages.flatMap(p => {
        if (fullText(p).includes(evidence)) return [event(p.id, sentenceOf(p, evidence), 'give', '旅人', evidence, '守门人')];
        if (fullText(p).includes(target)) return [event(p.id, sentenceOf(p, target), 'use', '旅人', target)];
        return [];
      })}));
    }
    if (kind === 'outline') return sse(JSON.stringify({steps:['走向石阶', '询问屋主', '等待回应', '廊下等待']}));
    if (kind === 'review') {
      if (mode === 'scan-review-fail') return new Response('synthetic review error', {status: 500});
      const input = JSON.parse(body.messages.at(-1).content);
      const findings = input.pairs.map(pair => ({id: pair.id, verdict: 'conflict', identity_match: true,
        time_overlap: true, source_id: 'original-1', evidence_quote: '钟响时守门人仍握着蓝色雨伞',
        reason: '合成复核：同一时点仍由守门人持有。'}));
      return sse(JSON.stringify({findings}));
    }
    if (kind === 'summary') {
      if (mode === 'archive-failure') return new Response('synthetic summary error', {status:503});
      if (mode === 'summary-hold') return new Response(new ReadableStream({start(controller) {
        blocked = controller;
        options.signal.addEventListener('abort', () => controller.error(options.signal.reason), {once:true});
      }}));
      return sse(JSON.stringify({summary:'旅人与守门人交谈后在廊下等待。'}));
    }
    if (mode === 'hold') return new Response(new ReadableStream({start(controller) {
      blocked = controller;
      options.signal.addEventListener('abort', () => controller.error(options.signal.reason), {once:true});
    }}));
    if (mode === 'length') return sse('合成半成品', 'length');
    if (mode === 'eof') return sse('合成半成品', null, false);
    if (mode === 'http-failure') return new Response('synthetic prose error', {status:500});
    return sse(prose);
  };
  async function until(fn, label) {
    const end = performance.now() + 15000;
    for (;;) {
      const result = await fn();
      if (result) return result;
      if (performance.now() > end) throw Error(`超时：${label}`);
      await new Promise(resolve => setTimeout(resolve, 10));
    }
  }
  const terminal = (api, id) => until(() => {
    const job = api.getJob(id);
    return ['done','error','cancelled'].includes(job.status) && !api.status().busy ? job : null;
  }, '任务结束');
  const snapshot = async () => JSON.parse(await store.exportData());
  try {
    await reset(); mode='hold'; calls=[]; blocked=null;
    const old = await baseline.startBranch('synthetic', options);
    await until(() => blocked, '旧版首章写作');
    const oldId = baseline.getJob(old.job_id).result.branch_id;
    await baseline.renameBranch(oldId, {title:'旧版生成中仍能改名'});
    ok((await baseline.getBranch(oldId)).title === '旧版生成中仍能改名', '未复现旧锁遗漏');
    baseline.cancelJob(old.job_id); await terminal(baseline, old.job_id);
    results.push('旧版复现：首章生成期间确实能够改名');

    await reset(); mode='success'; calls=[];
    const zero = await baseline.startBranch('synthetic', {...options, fork_chapter:0});
    const zeroJob = await terminal(baseline, zero.job_id);
    ok(zeroJob.status==='error' && calls.length>0, '未复现第 0 章先调用模型后失败');
    results.push('旧版复现：第 0 章接受提交并调用模型，最终失败');

    await reset(); calls=[];
    for (const patch of [{fork_chapter:0}, {fork_chapter:2}, {chapter_words:0}, {chapter_words:1.5}]) {
      let rejected=false;
      try { await engine.startBranch('synthetic', {...options, ...patch}); } catch { rejected=true; }
      ok(rejected, `非法输入被接受：${JSON.stringify(patch)}`);
    }
    ok(calls.length===0 && !engine.status().busy, '非法输入触发模型调用');
    results.push('新版非法章号/字数在模型调用前拒绝');

    await reset(); mode='hold'; calls=[]; blocked=null;
    const active = await engine.startBranch('synthetic', options);
    await until(() => blocked, '新版首章写作');
    const id = engine.getJob(active.job_id).result.branch_id;
    for (const action of [() => engine.renameBranch(id, {title:'不应成功'}),
      () => engine.deleteBranch(id), () => engine.truncateBranch(id)]) {
      let rejected=false;
      try { await action(); } catch { rejected=true; }
      ok(rejected, '生成中管理操作未被拒绝');
    }
    engine.cancelJob(active.job_id);
    const cancelled = await terminal(engine, active.job_id);
    ok(cancelled.status==='cancelled', '取消未标记 cancelled');
    ok((await engine.getBranch(id)).chapters.length===0, '取消后写入章节');
    await engine.renameBranch(id, {title:'结束后可以改名'});
    results.push('新版首章生成中管理操作拒绝；取消状态正确、无章节写入、结束后解锁');

    for (const failure of ['length','eof','http-failure']) {
      await reset(); mode=failure; calls=[];
      const before = await snapshot();
      const task = await engine.startContinue('existing', {model});
      const job = await terminal(engine, task.job_id);
      const after = await snapshot();
      ok(job.status==='error' && !job.published && !job.draft, `${failure} 状态或草稿错误`);
      ok(JSON.stringify(before.branch_chapters)===JSON.stringify(after.branch_chapters)
        && JSON.stringify(before.branch_memories)===JSON.stringify(after.branch_memories), `${failure} 发布半成品`);
      results.push(`${failure}：真实引擎标记 error，IndexedDB 无半成品/记忆写入`);
    }

    await reset(); mode='success'; calls=[];
    const success = await engine.startBranch('synthetic', options);
    const successJob = await terminal(engine, success.job_id);
    ok(successJob.status==='done' && successJob.published===true, '正常生成未完成');
    const publishedId=successJob.result.branch_id;
    ok((await engine.getBranch(publishedId)).chapters[0].text===prose, '正常正文未保存');
    ok((await snapshot()).branch_memories.length===1, '正文/记忆未共同保存');
    const preserved = (await engine.getBranch(publishedId)).chapters[0].text;
    mode='length';
    const continuation = await engine.startContinue(publishedId, {model});
    ok((await terminal(engine, continuation.job_id)).status==='error', '续写截断未报错');
    ok((await engine.getBranch(publishedId)).chapters.length===1
      && (await engine.getBranch(publishedId)).chapters[0].text===preserved, '失败续写破坏已保存章节');
    results.push('正常首章正文/记忆成功发布；随后失败续写保留已有章节');

    await reset(); mode='archive-failure'; calls=[];
    const archive = await engine.startContinue('existing', {model});
    const archiveJob = await terminal(engine, archive.job_id);
    ok(archiveJob.status==='error' && archiveJob.draft===prose && !archiveJob.published, '归档失败未保留完整草稿');
    ok((await engine.getBranch('existing')).chapters.length===0, '归档失败仍写入正文');
    // 与刷新相同的恢复路径：从内存移除任务，重新加载原快照，再通过公开 API 修订。
    const recovery = sessionStorage.getItem('qilu.job-recovery');
    engine.dismissJob(archive.job_id);
    sessionStorage.setItem('qilu.job-recovery', recovery);
    ok(engine.getJob(archive.job_id).recovered===true, '未走快照恢复路径');
    mode='success';
    const revision=await engine.startRevise(archive.job_id, {feedback:'请保留雨伞归属，完善对话。', model});
    const revised=await terminal(engine, revision.job_id);
    ok(revised.status==='done' && revised.published, '恢复草稿修订发布失败');
    ok((await engine.getBranch('existing')).chapters.length===1, '修订未发布或重复发布');
    results.push('归档失败保留完整草稿且不发布；经快照恢复、反馈修订后成功发布一次');

    calls=[];
    const beforeCheck=await snapshot();
    const check=await engine.startConsistencyCheck('existing',{chapter:1,model});
    const checked=await terminal(engine,check.job_id);
    ok(checked.status==='done' && checked.check_report.findings.length===1,'独立检查未生成报告');
    ok(checked.check_report.findings[0].source_label.includes('原作第 1 章'),'证据未定位');
    ok(calls.every(call => call.kind === 'check'), '检查不应调用续写模型流程');
    ok(JSON.stringify((await snapshot()).branch_chapters)===JSON.stringify(beforeCheck.branch_chapters),'检查修改了正文');
    results.push('独立检查返回可定位引用，真实 IndexedDB 正文不变');

    await reset(); mode='archive-failure'; calls=[];
    const final = await engine.startContinue('existing', {model});
    await terminal(engine, final.job_id);
    const draftCheck=await engine.startConsistencyCheck('existing',{chapter:1,draftJobId:final.job_id,model});
    const draftChecked=await terminal(engine,draftCheck.job_id);
    ok(draftChecked.draft===prose && draftChecked.check_report.draft_job_id===final.job_id,'检查未保留未发布草稿');
    // 刷新测试仍以失败草稿为起点；确认检查后草稿可继续修订。
    mode='archive-failure';
    const failedRevision=await engine.startRevise(draftCheck.job_id,{feedback:'核实雨伞归属',model});
    await terminal(engine,failedRevision.job_id);
    results.push('未发布草稿检查后仍保留完整正文且可按反馈修订');

    const recoveryBeforeRejoin = sessionStorage.getItem('qilu.job-recovery');
    await reset(); mode='success'; calls=[];
    const rejoinData = await snapshot();
    rejoinData.books = [{id:'synthetic', title:'合成接回小说', filename:'synthetic.txt', digest:'synthetic-rejoin', created_at:'2026-01-01'}];
    rejoinData.chapters = [
      {book_id:'synthetic', number:1, title:'第一章 出发', text:'第一章 出发\n\n旅人离开院子。'},
      {book_id:'synthetic', number:2, title:'第二章 被改写', text:'第二章 被改写\n\n原作中间情节。'},
      {book_id:'synthetic', number:3, title:'第三章 被改写', text:'第三章 被改写\n\n原作中间情节。'},
      {book_id:'synthetic', number:4, title:'第四章 接回', text:'第四章 接回\n\n旅人回到码头，故事在此接回。'},
    ];
    rejoinData.memories = []; rejoinData.branches = []; rejoinData.branch_chapters = []; rejoinData.branch_memories = [];
    await store.importData(JSON.stringify(rejoinData));
    for (const rejoin_chapter of [0, 1, 5, 2.5]) {
      let rejected=false;
      try { await engine.startBranch('synthetic', {...options, rejoin_chapter}); } catch { rejected=true; }
      ok(rejected, `非法接回章被接受：${rejoin_chapter}`);
    }
    ok(calls.length===0, '非法接回章触发模型调用');
    const rejoinTask = await engine.startBranch('synthetic', {...options, rejoin_chapter:4});
    const rejoinJob = await terminal(engine, rejoinTask.job_id);
    ok(rejoinJob.status==='done' && rejoinJob.published, '带接回点的首章生成失败');
    const rejoinBranch = await engine.getBranch(rejoinJob.result.branch_id);
    ok(rejoinBranch.rejoin_chapter===4 && rejoinBranch.rejoin_title==='第四章 接回', '接回点或标题未保存');
    ok((await engine.getBook('synthetic')).branches.some(b => b.id===rejoinBranch.id && b.rejoin_chapter===4 && b.rejoin_title==='第四章 接回'), '书库未返回接回信息');
    const rejoinPrompt = calls.map(call => call.body.messages?.map(m => m.content).join('\n') || '').join('\n');
    ok(rejoinPrompt.includes('接回目标原作第4章开头') && rejoinPrompt.includes('原作第4章接回'), '续写上下文未包含接回方向');
    results.push('创建支线可带接回点；非法接回章在调用模型前拒绝；首章上下文含接回方向');

    calls=[];
    await engine.setRejoin(rejoinBranch.id, {rejoin_chapter:3});
    const moved = await engine.getBranch(rejoinBranch.id);
    ok(moved.rejoin_chapter===3 && moved.rejoin_title==='第三章 被改写', '修改接回点失败');
    for (const rejoin_chapter of [1, 5, 2.5]) {
      let rejected=false;
      try { await engine.setRejoin(rejoinBranch.id, {rejoin_chapter}); } catch { rejected=true; }
      ok(rejected, `更新时接受了非法接回章：${rejoin_chapter}`);
    }
    const rejoinContinue = await engine.startContinue(rejoinBranch.id, {model});
    ok((await terminal(engine, rejoinContinue.job_id)).status==='done', '带接回点续写失败');
    const continuePrompt = calls.map(call => call.body.messages?.map(m => m.content).join('\n') || '').join('\n');
    ok(continuePrompt.includes('原作第3章（第三章 被改写）接回') && continuePrompt.includes('原作第2章由本支线 IF 章节替代'), '续写未使用更新后的接回点');
    const regenerated = await engine.startRegenerate(rejoinBranch.id, {model});
    const regeneratedJob = await terminal(engine, regenerated.job_id);
    ok(regeneratedJob.status==='done', '带接回点重新生成失败');
    ok((await engine.getBranch(regeneratedJob.result.branch_id)).rejoin_chapter===3, '重新生成未保留接回点');
    await engine.setRejoin(rejoinBranch.id, {rejoin_chapter:null});
    ok((await engine.getBranch(rejoinBranch.id)).rejoin_chapter===null, '取消接回失败');

    const clearTask = await engine.startBranch('synthetic', {...options, rejoin_chapter:2});
    ok((await terminal(engine, clearTask.job_id)).status==='done', '单章接回支线生成失败');
    const clearBranchId = clearTask.job_id && (await snapshot()).branches.find(b => b.rejoin_chapter===2)?.id;
    ok(clearBranchId, '未找到单章接回支线');
    const singleRegen = await engine.startRegenerate(clearBranchId, {model});
    const singleRegenJob = await terminal(engine, singleRegen.job_id);
    ok(singleRegenJob.status==='done' && (await engine.getBranch(singleRegenJob.result.branch_id)).rejoin_chapter===2, '单章支线重新生成未保留接回点');
    await engine.truncateBranch(clearBranchId);
    ok((await engine.getBranch(clearBranchId)).rejoin_chapter==null, '删除最后一章后未清除接回点');
    const emptyData = await snapshot();
    emptyData.branches.push({...branch, id:'empty-rejoin', rejoin_chapter:null});
    await store.importData(JSON.stringify(emptyData));
    let emptyRejected=false;
    try { await engine.setRejoin('empty-rejoin', {rejoin_chapter:3}); } catch { emptyRejected=true; }
    ok(emptyRejected, '空支线可设置接回点');
    results.push('接回点可更新、取消并在重新生成时保留；删掉最后一章会清除接回点，空支线不能设置接回');

    await reset(); mode='summary-hold'; calls=[]; blocked=null;
    const scanData = await snapshot();
    scanData.chapters = [
      {book_id:'synthetic', number:1, title:'第一章 雨后', text:'第一章 雨后\n\n旅人把蓝色雨伞交给守门人。钟响时守门人仍握着蓝色雨伞。'},
      {book_id:'synthetic', number:2, title:'第二章 过桥', text:'第二章 过桥\n\n廊下吹过微风。'},
      {book_id:'synthetic', number:3, title:'第三章 夜行', text:'第三章 夜行\n\n旅人撑开蓝色雨伞。'},
      {book_id:'synthetic', number:4, title:'第四章 归途', text:'第四章 归途\n\n远山有雪。'},
    ];
    scanData.memories=[]; scanData.branches=[]; scanData.branch_chapters=[]; scanData.branch_memories=[]; scanData.summary_cache=[];
    await store.importData(JSON.stringify(scanData));
    const readTask = await engine.startRead('synthetic', {through:4, model});
    await until(() => blocked, '阅读摘要阻塞');
    const scanTask = await engine.startOriginalScan('synthetic', {model});
    let conflictScanRejected = false;
    try { await engine.startBranch('synthetic', options); } catch { conflictScanRejected = true; }
    ok(conflictScanRejected, '原书初筛期间允许创建支线');
    const scanResult = await until(() => {
      const job = engine.getJob(scanTask.job_id);
      return ['done', 'error', 'cancelled'].includes(job.status) ? job : null;
    }, '原书初筛结束');
    ok(scanResult.status === 'done' && scanResult.scan_report?.findings?.length === 1, '原书初筛未生成预期结果');
    const scanFinding = scanResult.scan_report.findings[0];
    ok(scanFinding.certainty === 'conflict' && scanFinding.target_chapter === 3 && scanFinding.source_chapter === 1
      && scanFinding.reviewed === true && scanFinding.distance_layer === 'D3', '原书初筛结果字段错误 '+JSON.stringify(scanFinding));
    ok(scanResult.scan_report.summary.conflict === 1 && scanResult.scan_report.checked_at, '原书初筛统计缺失');
    const scanAgain = await engine.startOriginalScan('synthetic', {model});
    const scanAgainJob = await until(() => {
      const job = engine.getJob(scanAgain.job_id);
      return ['done', 'error', 'cancelled'].includes(job.status) ? job : null;
    }, '重复初筛结束');
    ok(scanAgainJob.status === 'error', '已完成初筛被无提示重跑');
    const scanHistory = await engine.getOriginalScanReport('synthetic', {model});
    ok(scanHistory?.findings?.length === 1 && scanHistory.findings[0].target_chapter === 3, '无法读取已保存初筛报告');
    engine.cancelJob(readTask.job_id);
    ok((await terminal(engine, readTask.job_id)).status === 'cancelled', '并行理解任务取消失败');
    results.push('原书初筛可与理解全书同时运行；规则与远距复核产出可定位结果；完成后可恢复报告，其他任务仍被互斥');

    await reset(); mode='scan-fail-one'; calls=[];
    const partialData = await snapshot();
    partialData.chapters = scanData.chapters;
    partialData.memories=[]; partialData.branches=[]; partialData.branch_chapters=[]; partialData.branch_memories=[]; partialData.summary_cache=[];
    await store.importData(JSON.stringify(partialData));
    const partialTask = await engine.startOriginalScan('synthetic', {model});
    const partialJob = await until(() => {
      const job = engine.getJob(partialTask.job_id);
      return ['done','error','cancelled'].includes(job.status) ? job : null;
    }, '部分失败初筛结束');
    ok(partialJob.status === 'done' && partialJob.scan_report?.complete === false
      && partialJob.scan_report.failures?.length === 1 && partialJob.scan_report.coverage.includes('3/4'),
      '有失败章节时仍标为完整覆盖或未记录失败');
    const partialBackup = await snapshot();
    const rows = partialBackup.summary_cache.filter(row => row.digest.startsWith('original-scan-v1:'));
    const baseRow = rows.find(row => !/:(?:e|r):|:report$/.test(row.digest));
    const key = baseRow.digest;
    const base = JSON.parse(baseRow.text);
    ok(base.version === 2 && !('events' in base || 'reviewed' in base || 'report' in base), '元数据仍内联初筛正文');
    const oldState = {...base, version: 1, events: [], reviewed: {}, report: partialJob.scan_report};
    for (const row of rows) {
      if (row.digest.startsWith(`${key}:e:`)) oldState.events.push(...JSON.parse(row.text));
      if (row.digest.startsWith(`${key}:r:`)) oldState.reviewed[row.digest.slice(key.length + 3)] = JSON.parse(row.text);
    }
    const oldReview = oldState.reviewed['original-3'];
    delete oldReview.review_key;
    delete oldReview.review_failed;
    oldReview.review_note = '另有 2 条远距线索未复核。';
    await store.importData(JSON.stringify({...partialBackup, _meta: {schema_version: 1},
      summary_cache: [{digest: key, text: JSON.stringify(oldState)}]}));
    ok((await engine.getOriginalScanReport('synthetic', {model})).complete === false, '旧版部分报告无法读取');
    mode='success'; calls=[];
    const retryTask = await engine.startOriginalScan('synthetic', {model});
    const retryJob = await until(() => {
      const job = engine.getJob(retryTask.job_id);
      return ['done','error','cancelled'].includes(job.status) ? job : null;
    }, '失败章节重试结束');
    ok(retryJob.status === 'done' && retryJob.scan_report?.complete === true
      && retryJob.scan_report.failures?.length === 0 && retryJob.scan_report.coverage.includes('4/4')
      && retryJob.scan_report.findings?.length === 1, '重试失败章节后仍未补齐完整结果');
    const retryCheckCalls = calls.filter(call => call.kind === 'check');
    ok(calls.filter(call => call.kind === 'review').length === 1, '旧复核组被错误复用');
    ok(retryCheckCalls.length === 1 && JSON.stringify(retryCheckCalls[0].body.messages).includes('第二章 过桥'),
      '重试时重新抽取了非失败章节');
    results.push('初筛失败章节不会标为完整；续跑只重试失败章节并补成完整报告');
    const {scanMarks} = await import('/src/original-scan.js');
    const checkedAt = retryJob.scan_report.checked_at;
    await scanMarks('synthetic', model, checkedAt, {id: 1, value: 'confirmed'});
    const migrated = await snapshot();
    ok(store.inspectBackup(JSON.stringify(migrated)).scan_records === 1, '标记分片被计作初筛记录');
    const cacheKeys = migrated.summary_cache.map(row => row.digest);
    ok(migrated._meta.schema_version === 2 && cacheKeys.includes(`${key}:report`)
      && cacheKeys.includes(`${key}:r:original-3`) && cacheKeys.includes(`${key}:e:original-1`)
      && cacheKeys.includes(`${key}:e:original-2`), '续跑迁移遗漏旧事件、重试事件、复核组或报告');
    const another = {...model, model: 'mock-other'};
    await engine.clearOriginalScanReport('synthetic', {model: another});
    ok((await engine.getOriginalScanReport('synthetic', {model})).complete, '清除其他配置误删原报告');
    await engine.clearOriginalScanReport('synthetic', {model});
    ok(!(await snapshot()).summary_cache.some(row => row.digest.startsWith(key)), '清除后残留初筛分片');
    await store.importData(JSON.stringify(migrated));
    ok((await scanMarks('synthetic', model, checkedAt))[1] === 'confirmed', '备份未恢复人工核对');
    ok((await scanMarks('synthetic', another, checkedAt))[1] === undefined, '人工标记跨模型泄漏');
    await scanMarks('synthetic', model, checkedAt, {id: 1, value: 'rejected'});
    ok((await scanMarks('synthetic', model, checkedAt))[1] === 'rejected', '不能更改人工核对');
    await scanMarks('synthetic', model, checkedAt, {id: 1, value: null});
    ok(!(await scanMarks('synthetic', model, checkedAt))[1], '不能清除人工核对');
    ok((await engine.getOriginalScanReport('synthetic', {model})).summary.conflict === 1, '分片备份恢复丢失报告');
    results.push('旧版初筛断点续跑自动迁移，按模型清除全部分片，恢复新版备份可读报告');

    await reset(); mode='scan-network-fail'; calls=[];
    const networkData = await snapshot();
    networkData.chapters = scanData.chapters;
    networkData.memories=[]; networkData.branches=[]; networkData.branch_chapters=[]; networkData.branch_memories=[]; networkData.summary_cache=[];
    await store.importData(JSON.stringify(networkData));
    const networkTask = await engine.startOriginalScan('synthetic', {model});
    const networkJob = await until(() => {
      const job = engine.getJob(networkTask.job_id);
      return ['done','error','cancelled'].includes(job.status) ? job : null;
    }, '连续网络失败暂停');
    ok(networkJob.status === 'error' && /连续网络失败/.test(networkJob.error || ''), '连续网络失败未暂停初筛');
    ok(calls.filter(call => call.kind === 'check').length === 3, '网络失败未在达到阈值时停止');
    const pausedReport = await engine.getOriginalScanReport('synthetic', {model});
    ok(pausedReport?.interrupted === true && pausedReport.pending_count > 0 && pausedReport.complete === false,
      '暂停后不可读取断点报告，无法在界面继续');
    mode='success'; calls=[];
    const recoveredTask = await engine.startOriginalScan('synthetic', {model});
    const recoveredJob = await until(() => {
      const job = engine.getJob(recoveredTask.job_id);
      return ['done','error','cancelled'].includes(job.status) ? job : null;
    }, '网络恢复后续跑');
    ok(recoveredJob.status === 'done' && recoveredJob.scan_report?.complete === true
      && recoveredJob.scan_report.coverage.includes('4/4') && recoveredJob.scan_report.findings.length === 1,
      '网络恢复后未续跑全部未完成章节');
    ok(calls.filter(call => call.kind === 'check').length === 4, '续跑未覆盖剩余及已失败章节');
    results.push('连续网络失败会暂停并保存进度，恢复后补齐剩余与失败章节');

    await reset(); mode='scan-review-fail'; calls=[];
    const reviewData = await snapshot();
    reviewData.chapters = scanData.chapters;
    reviewData.memories=[]; reviewData.branches=[]; reviewData.branch_chapters=[]; reviewData.branch_memories=[]; reviewData.summary_cache=[];
    await store.importData(JSON.stringify(reviewData));
    const reviewFailTask = await engine.startOriginalScan('synthetic', {model});
    const reviewFailJob = await until(() => {
      const job = engine.getJob(reviewFailTask.job_id);
      return ['done','error','cancelled'].includes(job.status) ? job : null;
    }, '复核失败初筛结束');
    ok(reviewFailJob.status === 'done' && reviewFailJob.scan_report?.complete === false
      && reviewFailJob.scan_report.review_failures === 1 && reviewFailJob.scan_report.failures?.length === 0,
      '复核失败被当成完整报告');
    mode='success'; calls=[];
    const reviewRetryTask = await engine.startOriginalScan('synthetic', {model});
    const reviewRetryJob = await until(() => {
      const job = engine.getJob(reviewRetryTask.job_id);
      return ['done','error','cancelled'].includes(job.status) ? job : null;
    }, '复核重试结束');
    ok(reviewRetryJob.status === 'done' && reviewRetryJob.scan_report?.complete === true
      && reviewRetryJob.scan_report.review_failures === 0 && reviewRetryJob.scan_report.findings.length === 1,
      '复核失败重试后未补齐报告');
    ok(calls.filter(call => call.kind === 'check').length === 0 && calls.filter(call => call.kind === 'review').length === 1,
      '复核重试不应重新抽取章节');
    results.push('复核失败不标完整；续跑只重试失败复核组，不重抽章节');

    await reset();
    if (recoveryBeforeRejoin !== null) sessionStorage.setItem('qilu.job-recovery', recoveryBeforeRejoin);

    localStorage.setItem('qilu.book', 'synthetic');
    return results;
  } finally { window.fetch=nativeFetch; }
}
