// 原书物品持有初筛：逐章抽取事件，离线跨章汇总，再复用远距复核。
// 只写 summary_cache 中的独立扫描状态，不改动原文章节、支线或阅读记忆。
import {REASONING_BUDGETS, identity, providerContext, tokenBytes} from './model.js';
import {req, transact} from './store.js';
import {canonicalItemName} from './custody-events.js';
import {CUSTODY_SYSTEM, EXTRACT_SCHEMA, attachItemMetadata, batchCustodySources, custodyPrompt, custodyRepairPrompt, judgeOriginalEvents, locateEvents} from './custody-check.js';
import {reviewDistantCandidates} from './custody-review.js';
import {baseKey, eventKey, reportKey, reviewKey, scanRange} from './scan-keys.js';

const WORKING_TOKENS = 100000;

async function sha256Hex(buffer) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', buffer));
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

function timestamp() {
  const date = new Date();
  const pad = value => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} `
    + `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

async function scanKey(bookId, config) {
  const hash = await sha256Hex(new TextEncoder().encode(identity(config)));
  return baseKey(bookId, hash);
}

function baseRecord(key, state) {
  const {events: _events, reviewed: _reviewed, report: _report, ...base} = state;
  const failedReviews = Object.values(state.reviewed || {}).filter(item => item?.review_failed).length;
  return {
    digest: key,
    text: JSON.stringify({...base, version: 2, updated_at: timestamp(), review_failed_count: failedReviews}),
  };
}

function parseScanRow(row) {
  try { return JSON.parse(row.text); }
  catch { throw new Error('初筛记录损坏，请先导出备份，再恢复可用的备份。'); }
}

async function loadState(key, reportOnly = false) {
  // 查看报告只读元数据与报告，不反序列化整本书的事件和复核结果。
  const rows = await transact(['summary_cache'], 'readonly', ({summary_cache: cache}) => reportOnly
    ? Promise.all([req(cache.get(key)), req(cache.get(reportKey(key)))]).then(rows => rows.filter(Boolean))
    : req(cache.getAll(scanRange(key))));
  const baseRow = rows.find(row => row.digest === key);
  if (!baseRow) return null;
  const base = parseScanRow(baseRow);
  const legacy = base.version !== 2 || Array.isArray(base.events) || (base.reviewed && typeof base.reviewed === 'object')
    || base.report !== undefined;
  let state;
  if (legacy) {
    state = {...base, events: base.events || [], reviewed: base.reviewed || {}, report: base.report ?? null};
  } else {
    const events = [];
    const reviewed = {};
    let report = null;
    const eventPrefix = `${key}:e:`;
    const reviewPrefix = `${key}:r:`;
    for (const row of rows) {
      if (row.digest.startsWith(eventPrefix)) {
        const batch = parseScanRow(row);
        if (!Array.isArray(batch)) throw new Error('初筛事件分片格式无效。');
        events.push(...batch);
      } else if (row.digest.startsWith(reviewPrefix)) reviewed[row.digest.slice(reviewPrefix.length)] = parseScanRow(row);
      else if (row.digest === reportKey(key)) report = parseScanRow(row);
    }
    if (base.phase === 'done' && !report) throw new Error('初筛报告分片缺失，请恢复完整备份。');
    const chapterOf = event => {
      const match = /^original-(\d+)$/.exec(event.passage || '');
      return match ? Number(match[1]) : Infinity;
    };
    events.sort((a, b) => chapterOf(a) - chapterOf(b) || (a.offset || 0) - (b.offset || 0));
    state = {...base, events, reviewed, report};
  }
  Object.defineProperty(state, '__legacy', {value: legacy, enumerable: false, configurable: true});
  return state;
}

// 旧版单行内联状态在首次续跑时原子迁移为 base + 分片；失败则仍保留旧行可重试。
async function migrateState(key, state) {
  const groups = new Map();
  for (const event of state.events || []) {
    if (!groups.has(event.passage)) groups.set(event.passage, []);
    groups.get(event.passage).push(event);
  }
  await transact(['summary_cache'], 'readwrite', async s => {
    for (const [passage, events] of groups) {
      s.summary_cache.put({digest: eventKey(key, passage), text: JSON.stringify(events)});
    }
    for (const [targetId, result] of Object.entries(state.reviewed || {})) {
      s.summary_cache.put({digest: reviewKey(key, targetId), text: JSON.stringify(result)});
    }
    if (state.report) s.summary_cache.put({digest: reportKey(key), text: JSON.stringify(state.report)});
    s.summary_cache.put(baseRecord(key, state));
  });
  Object.defineProperty(state, '__legacy', {value: false, enumerable: false, configurable: true});
}

// patch: {events: [passage], reviews: [targetId], removedReviews: [targetId], report: true|false}
async function saveState(key, state, patch = {}) {
  state.updated_at = timestamp();
  await transact(['summary_cache'], 'readwrite', async s => {
    s.summary_cache.put(baseRecord(key, state));
    for (const passage of patch.events || []) {
      const events = (state.events || []).filter(event => event.passage === passage);
      s.summary_cache.put({digest: eventKey(key, passage), text: JSON.stringify(events)});
    }
    for (const targetId of patch.reviews || []) {
      if (state.reviewed?.[targetId] === undefined) s.summary_cache.delete(reviewKey(key, targetId));
      else s.summary_cache.put({digest: reviewKey(key, targetId), text: JSON.stringify(state.reviewed[targetId])});
    }
    for (const targetId of patch.removedReviews || []) {
      s.summary_cache.delete(reviewKey(key, targetId));
    }
    if (patch.report === true && state.report) {
      s.summary_cache.put({digest: reportKey(key), text: JSON.stringify(state.report)});
    } else if (patch.report === false) {
      s.summary_cache.delete(reportKey(key));
    }
    if (patch.report !== undefined) s.summary_cache.delete(`${key}:marks`);
  });
}

function failureReason(error) {
  const message = String(error?.message ?? '');
  const http = /^模型 API 返回 (\d{3})/.exec(message);
  return (http ? `接口 HTTP ${http[1]}` : message || '提取失败').slice(0, 160);
}

function isTransientFailure(reason) {
  if (/^接口 HTTP (?:408|429|5\d\d)\b/.test(reason)) return true;
  if (/模型响应空闲超时|TimeoutError|请求被中止/.test(reason)) return true;
  return /Failed to fetch|network error|无法调用模型 API/i.test(reason);
}

async function extractBatchEvents(ctx, batch, thinking, repair = null) {
  const {content} = await ctx.generate(CUSTODY_SYSTEM,
    repair ? custodyRepairPrompt(batch, repair.diagnosis) : custodyPrompt(batch), {
      maxTokens: 8000, temperature: 0.1, schema: EXTRACT_SCHEMA, thinking,
    });
  try { return JSON.parse(content); } catch { return null; }
}

async function extractChapterEvents(ctx, chapter, sourceId, budget, config) {
  const batches = batchCustodySources([{id: sourceId, text: chapter.text}], budget);
  const events = [];
  for (const batch of batches) {
    ctx.check();
    const thinking = config.reasoning_effort !== 'none';
    let raw;
    try {
      raw = await extractBatchEvents(ctx, batch, thinking);
    } catch (error) {
      if (!thinking || !/token 上限/.test(String(error?.message || ''))) throw error;
      // 低思考模式仍可能把预算耗在推理上；对触达总 token 上限的章节关闭思考重试当前段。
      ctx.update({stage: `原书初筛提取 第 ${chapter.number} 段：关闭思考重试`});
      raw = await extractBatchEvents(ctx, batch, false);
    }
    ctx.check();
    let located = locateEvents(raw, batch, {requireSentence: true});
    if (located.invalid) {
      // 引用/结构校验失败只做一次定向纠错；第二次仍失败则整段失败，不保存未校验事件。
      ctx.update({stage: `原书初筛提取 第 ${chapter.number} 段：按引用问题纠正一次`});
      const repaired = await extractBatchEvents(ctx, batch, false, {diagnosis: located.diagnosis});
      ctx.check();
      const second = locateEvents(repaired, batch, {requireSentence: true});
      if (second.invalid) throw new Error(second.invalid);
      located = second;
    }
    const byId = new Map(batch.map(part => [part.id, part]));
    for (const event of located.events) {
      const part = byId.get(event.passage);
      const {sentence: _sentence, offset: localOffset, ...rest} = event;
      events.push({...rest, passage: sourceId, offset: part.offset + localOffset});
    }
  }
  return events;
}

function addChapterMeta(item, targetId, chapterByNumber) {
  const targetChapter = Number(String(targetId || '').replace(/^original-/, ''));
  const sourceChapter = Number(String(item.source_id || '').replace(/^original-/, ''));
  const target = chapterByNumber.get(targetChapter);
  const source = chapterByNumber.get(sourceChapter);
  return {
    ...item,
    target_chapter: Number.isInteger(targetChapter) ? targetChapter : null,
    target_title: target?.title ?? '',
    target_label: target ? `原作第 ${targetChapter} 章 · ${target.title}` : '',
    source_chapter: Number.isInteger(sourceChapter) ? sourceChapter : null,
    source_title: source?.title ?? '',
  };
}

// 复核只读取命中的证据附近原文；同一证据章的重叠区间合并，避免重复片段导致引用歧义。
function buildReviewSources(group, chapterByNumber) {
  const intervals = new Map();
  for (const item of group) {
    if (!(item.evidence_span > 1)) continue;
    const match = /^original-(\d+)$/.exec(item.source_id || '');
    if (!match) continue;
    const row = chapterByNumber.get(Number(match[1]));
    if (!row || !Number.isInteger(item.evidence_offset)) continue;
    const quote = item.evidence_quote;
    if (row.text.slice(item.evidence_offset, item.evidence_offset + quote.length) !== quote) continue;
    const start = Math.max(0, item.evidence_offset - 500);
    const end = Math.min(row.text.length, item.evidence_offset + quote.length + 500);
    const list = intervals.get(row.number) ?? [];
    list.push([start, end]);
    intervals.set(row.number, list);
  }
  const out = [];
  for (const [number, list] of intervals) {
    const row = chapterByNumber.get(number);
    list.sort((a, b) => a[0] - b[0]);
    const merged = [];
    for (const interval of list) {
      const last = merged.at(-1);
      if (last && interval[0] <= last[1] + 80) last[1] = Math.max(last[1], interval[1]);
      else merged.push([...interval]);
    }
    for (const [start, end] of merged) {
      out.push({id: `original-${number}`, offset: start, text: row.text.slice(start, end)});
    }
  }
  return out;
}

const needsReview = result => !result?.review_key || result.review_failed || /失败|未复核|超出复核预算/.test(result.review_note || '');

export async function loadOriginalScanReport(bookId, config) {
  const state = await loadState(await scanKey(bookId, config), true);
  if (!state) return null;
  if (state.report) {
    const stale = Object.values(state.reviewed).filter(needsReview).length;
    return stale > (state.report.review_failures || 0)
      ? {...state.report, complete: false, review_failures: stale, review_note: '旧版复核记录缺少校验信息或未完成，请重试复核。'}
      : state.report;
  }
  if (state.complete) return null;
  // 页面/网络中断时任务可能还没进入汇总阶段；报告尚未生成，但必须让界面看到断点并可续跑。
  const total = state.total || 0;
  const pending = Array.isArray(state.pending) ? state.pending.length
    : Math.max(0, total - Math.max(0, (state.next_chapter || 1) - 1));
  const failures = state.failures || [];
  const failedReviews = state.review_failed_count ?? Object.values(state.reviewed || {}).filter(item => item?.review_failed).length;
  const succeeded = Math.max(0, total - pending - failures.length);
  return {
    book_id: state.book_id, book_title: state.book_title, total, complete: false, interrupted: true,
    checked_at: state.updated_at || state.started_at, model: state.model, reasoning_effort: state.reasoning_effort,
    failures, review_failures: failedReviews, findings: [], explained: [],
    summary: {conflict: 0, uncertain: 0, explained: 0}, pending_count: pending, phase: state.phase,
    coverage: `上次原书初筛已中断：已抽取 ${succeeded}/${total} 段，待处理 ${pending} 段，失败 ${failures.length} 段。`,
    note: '上次任务未完成或被网络/页面中断；点击“继续原书初筛”可从断点继续，不会重新抽取已成功章节。',
  };
}

// 人工标记独立于模型报告；跨标签页逐项合并，旧页面不能覆盖新报告的标记。
export async function scanMarks(bookId, config, checkedAt, change = null) {
  const key = await scanKey(bookId, config);
  const digest = `${key}:marks`;
  return transact(['summary_cache'], change ? 'readwrite' : 'readonly', async ({summary_cache: cache}) => {
    const row = await req(cache.get(digest));
    const saved = row && parseScanRow(row);
    const marks = saved?.checked_at === checkedAt ? {...saved.marks} : {};
    if (change) {
      const root = await req(cache.get(key));
      const base = root && parseScanRow(root);
      let reportTime = base?.report?.checked_at ?? base?.report_time;
      if (!reportTime && base?.phase === 'done') {
        const report = await req(cache.get(reportKey(key)));
        if (!report) throw new Error('初筛报告分片缺失，请恢复完整备份。');
        reportTime = parseScanRow(report).checked_at;
      }
      if (!base || base.phase !== 'done' || reportTime !== checkedAt) {
        throw new Error('初筛报告已变化，请刷新后再核对。');
      }
      const {id, value} = change;
      if (!Number.isSafeInteger(id) || id < 1 || !['confirmed', 'rejected', null].includes(value)) throw new Error('核对标记无效。');
      if (value) marks[id] = value;
      else delete marks[id];
      cache.put({digest, text: JSON.stringify({checked_at: checkedAt, marks})});
    }
    return marks;
  });
}

export async function clearOriginalScanReport(bookId, config) {
  const key = await scanKey(bookId, config);
  await transact(['summary_cache'], 'readwrite', s => req(s.summary_cache.delete(scanRange(key))));
  return {ok: true};
}

export async function originalScanJob(ctx, bookId, config) {
  const book = await transact(['books'], 'readonly', s => req(s.books.get(bookId)));
  if (!book) throw new Error('找不到这本小说');
  const chapters = (await transact(['chapters'], 'readonly', s => req(s.chapters.getAll(
    IDBKeyRange.bound([bookId, -Infinity], [bookId, Infinity]))))).sort((a, b) => a.number - b.number);
  if (!chapters.length) throw new Error('小说没有可扫描的章节。');
  const total = chapters.length;
  const chapterByNumber = new Map(chapters.map(row => [row.number, row]));
  const key = await scanKey(bookId, config);
  let state = await loadState(key);
  const oldFailed = [...new Set((state?.failures || []).map(item => item.chapter))].sort((a, b) => a - b);
  const hasFailedReviews = Object.values(state?.reviewed || {}).some(needsReview);
  if (state?.complete && !oldFailed.length && !hasFailedReviews) {
    throw new Error('这个模型配置下的原书初筛已经完成；如需重新扫描，请清空对应的初筛记录后再试。');
  }
  if (!state) {
    state = {
      version: 1, book_id: bookId, book_title: book.title, total, phase: 'extract', next_chapter: 1,
      pending: chapters.map(chapter => chapter.number), events: [], reviewed: {}, failures: [],
      started_at: timestamp(), model: config.model, reasoning_effort: config.reasoning_effort, complete: false,
    };
  } else {
    // 已有事件按当前名称规则迁移，避免旧抽取结果里的不同写法在续跑时无法对齐。
    state.events = (state.events || []).map(event =>
      attachItemMetadata({...event, item: canonicalItemName(event.item)}));
    if (state.__legacy) await migrateState(key, state);
    // 兼容此前把“有失败章节”误标为 complete 的旧状态：只要有失败章节就视为未完成，只重试失败章节。
    let clearReport = false;
    if (state.phase === 'done' || state.phase === 'analyze' || state.report) {
      if (oldFailed.length) {
        state.pending = oldFailed;
        state.failures = [];
        state.phase = 'extract';
        // 保留已成功的复核组；仅对失败或内容已变化的复核组重跑。
        clearReport = !!state.report;
        state.report = null;
        state.complete = false;
      } else if (hasFailedReviews) {
        // 保留已成功的复核组，只重跑 review_failed 的组。
        state.phase = 'analyze';
        state.complete = false;
        clearReport = !!state.report;
        state.report = null;
      } else if (state.phase !== 'analyze') {
        state.phase = 'analyze';
        state.complete = false;
      }
    } else {
      const pendingSet = new Set(Array.isArray(state.pending)
        ? state.pending : chapters.filter(chapter => chapter.number >= (state.next_chapter || 1)).map(chapter => chapter.number));
      // 若上次因连续网络失败暂停，失败章节不在 pending 中，但必须加入下次续跑队列。
      for (const number of oldFailed) pendingSet.add(number);
      state.pending = [...pendingSet].sort((a, b) => a - b);
      // 重新排队的失败段仅计入待处理，避免再次中断时重复扣减成功数。
      state.failures = [];
    }
    if (clearReport) await saveState(key, state, {report: false});
  }
  const budget = Math.min(12000, Math.min(providerContext(config), WORKING_TOKENS) - 8000
    - REASONING_BUDGETS[config.reasoning_effort] - tokenBytes(CUSTODY_SYSTEM)
    - tokenBytes(JSON.stringify(EXTRACT_SCHEMA)) - 2048);
  if (budget < 1000) throw new Error('模型上下文窗口太小，无法运行原书初筛。');

  if (state.phase === 'extract') {
    const pending = new Set(state.pending ?? chapters.map(chapter => chapter.number));
    const extractedCount = () => Math.max(0, total - pending.size - state.failures.length);
    let consecutiveNetworkFailures = 0;
    ctx.update({stage: `原书矛盾初筛：待处理 ${pending.size}/${total} 段`,
      progress: extractedCount(), total});
    for (const chapter of chapters) {
      if (!pending.has(chapter.number)) continue;
      ctx.check();
      ctx.update({stage: `原书初筛提取 第 ${chapter.number}/${total} 段：${chapter.title}`,
        progress: extractedCount(), total});
      state.failures = state.failures.filter(item => item.chapter !== chapter.number);
      let savedEvents = false;
      try {
        const events = await extractChapterEvents(ctx, chapter, `original-${chapter.number}`, budget, config);
        state.events = state.events.filter(event => event.passage !== `original-${chapter.number}`);
        state.events.push(...events);
        consecutiveNetworkFailures = 0;
        savedEvents = true;
      } catch (error) {
        ctx.check();
        const reason = failureReason(error);
        state.failures.push({chapter: chapter.number, title: chapter.title, reason});
        consecutiveNetworkFailures = isTransientFailure(reason) ? consecutiveNetworkFailures + 1 : 0;
      }
      pending.delete(chapter.number);
      state.pending = [...pending].sort((a, b) => a - b);
      state.next_chapter = Math.max(state.next_chapter || 1, chapter.number + 1);
      await saveState(key, state, savedEvents ? {events: [`original-${chapter.number}`]} : {});
      ctx.update({progress: extractedCount(), total});
      if (consecutiveNetworkFailures >= 3) {
        throw new Error('连续网络失败，已暂停原书初筛；已完成进度与失败章节已保存，可稍后重试。');
      }
    }
    if (state.pending.length) {
      await saveState(key, state);
      return {book_id: bookId};
    }
    state.phase = 'analyze';
    await saveState(key, state);
  }

  if (state.phase === 'analyze') {
    const sources = chapters.map(row => ({
      id: `original-${row.number}`, label: `原作第 ${row.number} 章 · ${row.title}`, text: row.text,
    }));
    const order = new Map(sources.map((source, index) => [source.id, index]));
    const events = [...state.events].sort((a, b) =>
      (order.get(a.passage) ?? 0) - (order.get(b.passage) ?? 0) || a.offset - b.offset);
    const raw = judgeOriginalEvents(events, sources);
    const groups = new Map();
    for (const item of raw.findings) {
      const targetId = item.target_passage;
      if (!targetId) continue;
      if (!groups.has(targetId)) groups.set(targetId, []);
      groups.get(targetId).push(item);
    }
    const ids = [...groups.keys()].sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0));
    const idSet = new Set(ids);
    const prunedIds = [];
    for (const targetId of Object.keys(state.reviewed || {})) {
      if (!idSet.has(targetId)) { delete state.reviewed[targetId]; prunedIds.push(targetId); }
    }
    if (prunedIds.length) await saveState(key, state, {removedReviews: prunedIds});
    let consecutiveNetworkFailures = 0;
    const extracted = total - state.failures.length;
    for (const [index, targetId] of ids.entries()) {
      ctx.check();
      const group = groups.get(targetId);
      const groupKey = JSON.stringify(group.map(item => [item.target_quote, item.source_id,
        item.evidence_quote, item.target_offset, item.evidence_offset, item.reason]));
      const saved = state.reviewed[targetId];
      if (!needsReview(saved) && saved.review_key === groupKey) continue;
      const targetChapter = Number(String(targetId).replace(/^original-/, ''));
      const targetIndex = sources.findIndex(source => source.id === targetId);
      const sourcesForReview = sources.slice(0, targetIndex + 1);
      const review_sources = buildReviewSources(group, chapterByNumber);
      ctx.update({stage: `原书初筛复核 第 ${index + 1}/${ids.length} 组（第 ${targetChapter} 段）`, progress: extracted, total});
      const reviewed = await reviewDistantCandidates(ctx,
        {findings: group, review_sources}, sourcesForReview);
      state.reviewed[targetId] = {
        findings: reviewed.findings ?? group,
        explained: reviewed.explained ?? [],
        review_note: reviewed.review_note ?? '',
        review_failed: reviewed.review_failed === true,
        review_key: groupKey,
        ...(reviewed.review_error ? {review_error: reviewed.review_error} : {}),
      };
      if (reviewed.review_failed && reviewed.review_error === 'network') consecutiveNetworkFailures += 1;
      else consecutiveNetworkFailures = 0;
      await saveState(key, state, {reviews: [targetId]});
      if (consecutiveNetworkFailures >= 3) {
        throw new Error('连续网络失败，已暂停原书初筛复核；已完成复核与失败组已保存，可稍后重试。');
      }
    }

    const findings = [];
    const explained = [];
    for (const targetId of ids) {
      const result = state.reviewed[targetId] ?? {findings: groups.get(targetId), explained: []};
      for (const item of result.findings) findings.push(addChapterMeta(item, targetId, chapterByNumber));
      for (const item of result.explained) explained.push(addChapterMeta(item, targetId, chapterByNumber));
    }
    findings.forEach((item, index) => { item.id = index + 1; });
    explained.forEach((item, index) => { item.id = index + 1; });
    const conflict = findings.filter(item => item.certainty === 'conflict').length;
    const uncertain = findings.filter(item => item.certainty !== 'conflict').length;
    const failedReviews = ids.filter(id => state.reviewed[id]?.review_failed).length;
    const complete = state.failures.length === 0 && failedReviews === 0;
    const reviewNotes = [...new Set(ids.map(id => state.reviewed[id]?.review_note).filter(Boolean))];
    const report = {
      book_id: bookId, book_title: book.title, total, complete, checked_at: timestamp(),
      model: config.model, reasoning_effort: config.reasoning_effort,
      failures: state.failures, review_failures: failedReviews,
      review_note: reviewNotes.join(' '),
      findings, explained,
      summary: {conflict, uncertain, explained: explained.length},
      coverage: `逐章抽取 ${total - state.failures.length}/${total} 段；物品持有初筛，不含人物位置与知情范围。`
        + (failedReviews ? `有 ${failedReviews} 个远距复核组失败待重试。` : ''),
      note: complete
        ? '只报告物品持有和交接候选；未命中不代表没有矛盾，所有条目都需回原文核对。'
        : `仅抽取 ${total - state.failures.length}/${total} 段或部分复核失败，报告不完整；重试后才会更新结论。`,
    };
    state.report = report;
    state.report_time = report.checked_at;
    state.complete = complete;
    state.phase = 'done';
    await saveState(key, state, {report: true});
    ctx.update({stage: complete ? '原书矛盾初筛完成'
      : `原书矛盾初筛部分完成：${state.failures.length} 段抽取失败、${failedReviews} 个复核组失败，可重试未完成部分`,
      progress: extracted, total, scan_report: report});
    return {book_id: bookId};
  }
  return {book_id: bookId};
}
