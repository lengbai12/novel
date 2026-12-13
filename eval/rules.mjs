// 物品持有规则引擎：只读人工（或日后模型抽取）给出的事件序列，不碰原文推理。
// 判定原则：只有“唯一物品 + 同一场景 + 无交接 + 无时间跳跃”才报冲突，其余降为证据不足。
// 分叉后的原作（later_original）永远不参与判断。

export const SCOPES = ['original', 'if_previous', 'target', 'later_original'];
export const EVENT_KINDS = ['holds', 'use', 'give', 'take', 'lose', 'retrieve', 'gap'];
export const LABELS = ['conflict', 'uncertain', 'ok'];

const UNRESOLVED = '?';

export function validateCase(testCase) {
  const errors = [];
  const fail = message => errors.push(`${testCase.id}：${message}`);
  if (!LABELS.includes(testCase.label)) fail(`标签无效 ${testCase.label}`);
  const passages = new Map();
  for (const passage of testCase.passages ?? []) {
    if (passages.has(passage.id)) fail(`段落 id 重复 ${passage.id}`);
    if (!SCOPES.includes(passage.scope)) fail(`段落范围无效 ${passage.scope}`);
    if (typeof passage.text !== 'string' || !passage.text.trim()) fail(`段落为空 ${passage.id}`);
    passages.set(passage.id, passage);
  }
  if ([...passages.values()].filter(p => p.scope === 'target').length !== 1) fail('必须恰好有一个目标段');
  for (const [index, event] of (testCase.events ?? []).entries()) {
    const label = `事件 ${index + 1}`;
    const passage = passages.get(event.passage);
    if (!passage) { fail(`${label} 引用了不存在的段落 ${event.passage}`); continue; }
    if (!EVENT_KINDS.includes(event.kind)) fail(`${label} 类型无效 ${event.kind}`);
    if (!event.quote || !passage.text.includes(event.quote)) fail(`${label} 的引用不在段落 ${event.passage} 中：${event.quote}`);
    if (event.kind !== 'gap' && !testCase.items?.[event.item]) fail(`${label} 引用了未定义物品 ${event.item}`);
    if (event.kind === 'give' && !event.to) fail(`${label} give 缺少 to`);
  }
  if (testCase.label !== 'ok') {
    const list = evidenceList(testCase);
    const target = [...passages.values()].find(p => p.scope === 'target');
    if (!list.length) fail('冲突/证据不足的案例必须给出 evidence');
    for (const evidence of list) {
      const source = passages.get(evidence.source_id);
      if (!source || !source.text.includes(evidence.source_quote)) fail('evidence.source_quote 不在来源段中');
      if (!target?.text.includes(evidence.target_quote)) fail('evidence.target_quote 不在目标段中');
      if (source?.scope === 'later_original') fail('证据不能来自分叉后的原作');
    }
  }
  return errors;
}

// evidence 可以是一条，也可以是若干条“都可接受”的依据；命中其中任一条即算对。
export function evidenceList(testCase) {
  const raw = testCase.evidence;
  return Array.isArray(raw) ? raw : raw ? [raw] : [];
}

export function checkCustody(testCase) {
  const errors = validateCase(testCase);
  if (errors.length) throw new Error(errors.join('\n'));
  return applyRules(testCase);
}

// 只执行规则，不校验案例标签；输入可以是人工标注的事件，也可以是模型抽取的事件。
export function applyRules(testCase) {
  const passages = new Map(testCase.passages.map(p => [p.id, p]));
  const name = id => testCase.names?.[id] ?? testCase.items?.[id]?.name ?? id;
  const events = testCase.events.filter(e => passages.get(e.passage)?.scope !== 'later_original');
  const state = new Map();
  const findings = [];

  function report(verdict, item, previous, current, reason) {
    findings.push({
      verdict, item, reason,
      source: {passage: previous.passage, quote: previous.quote},
      target: {passage: current.passage, quote: current.quote},
    });
  }

  function observe(event, actor) {
    const known = state.get(event.item);
    const inTarget = passages.get(event.passage).scope === 'target';
    if (!known) { state.set(event.item, {holder: actor, event, gap: null}); return; }
    if (actor === UNRESOLVED) {
      if (inTarget) report('uncertain', event.item, known.event, event, `${name(event.item)}的使用者指代无法确定，不下结论`);
      return;
    }
    if (known.holder === actor) { known.event = event; known.gap = null; return; }
    if (inTarget) {
      const unique = testCase.items?.[event.item]?.unique !== false;
      const where = known.holder === null ? '已经丢失' : `由${name(known.holder)}持有`;
      if (!unique) {
        report('uncertain', event.item, known.event, event, `${name(event.item)}不是唯一物品，无法确认是同一件`);
      } else if (known.gap) {
        report('uncertain', event.item, known.event, event, `${name(event.item)}此前${where}，中间有时间跳跃，可能在叙述之外发生过交接`);
      } else {
        report('conflict', event.item, known.event, event, `${name(event.item)}此前${where}，此处由${name(actor)}使用，中间没有交接或取回`);
      }
    }
    state.set(event.item, {holder: actor, event, gap: null});
  }

  for (const event of events) {
    switch (event.kind) {
      case 'holds':
      case 'use':
        observe(event, event.actor);
        break;
      case 'give':
        observe(event, event.actor);
        state.set(event.item, {holder: event.to, event, gap: null});
        break;
      case 'take':
        if (event.from) observe(event, event.from);
        state.set(event.item, {holder: event.actor, event, gap: null});
        break;
      case 'retrieve':
        state.set(event.item, {holder: event.actor, event, gap: null});
        break;
      case 'lose':
        state.set(event.item, {holder: null, event, gap: null});
        break;
      case 'gap':
        for (const entry of state.values()) entry.gap = event;
        break;
      default:
        throw new Error(`未知事件类型 ${event.kind}`);
    }
  }
  const predicted = findings.some(f => f.verdict === 'conflict') ? 'conflict'
    : findings.length ? 'uncertain' : 'ok';
  return {predicted, findings};
}
