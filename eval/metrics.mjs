// 评测指标。results: [{id, label, predicted, targetHit?, evidenceHit?}]。
// predicted 为 'invalid' 表示没有可用答案。
// targetHit：命中“出错句”；evidenceHit：**同时**命中“出错句”和“依据句”（双端定位）。

const LABELS = ['conflict', 'uncertain', 'ok'];

export function score(results) {
  const matrix = Object.fromEntries([...LABELS, 'invalid'].map(p => [p, Object.fromEntries(LABELS.map(l => [l, 0]))]));
  for (const {label, predicted} of results) matrix[predicted][label] += 1;
  const count = label => results.filter(r => r.label === label).length;
  const hit = (label, predicted) => matrix[predicted][label];
  const ratio = (n, d) => (d ? n / d : null);

  const predictedConflict = results.filter(r => r.predicted === 'conflict').length;
  const conflicts = count('conflict');
  const oks = count('ok');
  const detected = results.filter(r => r.label === 'conflict' && r.predicted === 'conflict');
  return {
    total: results.length,
    matrix,
    accuracy: ratio(results.filter(r => r.label === r.predicted).length, results.length),
    conflictPrecision: ratio(hit('conflict', 'conflict'), predictedConflict),
    conflictRecall: ratio(hit('conflict', 'conflict'), conflicts),
    // 合理情节被报成明确冲突，是本项目最需要控制的误报。
    falseAlarmRate: ratio(hit('ok', 'conflict'), oks),
    missRate: ratio(hit('conflict', 'ok') + hit('conflict', 'uncertain'), conflicts),
    uncertainAsConflict: ratio(hit('uncertain', 'conflict'), count('uncertain')),
    invalid: results.filter(r => r.predicted === 'invalid').length,
    targetHitRate: ratio(detected.filter(r => r.targetHit).length, detected.length),
    evidenceHitRate: ratio(detected.filter(r => r.evidenceHit).length, detected.length),
  };
}

// 平凡基线：不看内容，只给固定答案。必须一并报告，避免数据不平衡时的虚高。
export function trivialBaselines(results) {
  const fixed = predicted => score(results.map(r => ({...r, predicted, targetHit: false, evidenceHit: false})));
  return {alwaysOk: fixed('ok'), alwaysConflict: fixed('conflict')};
}

// 在“未改动原文”上，每 1 万字的告警数（密度）。characters 为实际检查的字数。
export function alarmsPer10k(alarmCount, characters) {
  if (!Number.isFinite(characters) || characters <= 0) return null;
  return (alarmCount / characters) * 10000;
}

const percent = value => (value === null ? '—' : `${(value * 100).toFixed(0)}%`);

export function formatScore(name, result) {
  const lines = [
    `## ${name}（${result.total} 例）`,
    `- 总体一致：${percent(result.accuracy)}`,
    `- 冲突精确率 ${percent(result.conflictPrecision)} ｜ 冲突召回率 ${percent(result.conflictRecall)}`,
    `- 合理情节误报为冲突：${percent(result.falseAlarmRate)} ｜ 冲突被漏掉：${percent(result.missRate)} ｜ 证据不足被报成冲突：${percent(result.uncertainAsConflict)}`,
    `- 冲突命中时：出错句位置正确 ${percent(result.targetHitRate)} ｜ 两端都正确 ${percent(result.evidenceHitRate)} ｜ 无可用答案：${result.invalid}`,
    '', '| 预测＼人工 | conflict | uncertain | ok |', '|---|---|---|---|',
  ];
  for (const predicted of [...LABELS, 'invalid']) {
    lines.push(`| ${predicted} | ${LABELS.map(l => result.matrix[predicted][l]).join(' | ')} |`);
  }
  return lines.join('\n');
}

export function formatBaselines(results) {
  const {alwaysOk, alwaysConflict} = trivialBaselines(results);
  return [
    '平凡基线（不看内容）：',
    `- 总是“没问题”：总体一致 ${percent(alwaysOk.accuracy)}，冲突召回 ${percent(alwaysOk.conflictRecall)}`,
    `- 总是“冲突”：总体一致 ${percent(alwaysConflict.accuracy)}，合理情节误报 ${percent(alwaysConflict.falseAlarmRate)}`,
  ].join('\n');
}

// 两个引用互相包含即视为重合。
export function quotesOverlap(a, b) {
  if (!a || !b) return false;
  return a.includes(b) || b.includes(a);
}

// 双端定位：预测的“出错句”与“依据句”分别与人工标注比较。
// expected 可以是一条，也可以是若干条都可接受的依据，命中任一条即可。
export function twoWayHit(predicted, expected) {
  const list = Array.isArray(expected) ? expected : expected ? [expected] : [];
  let targetHit = false;
  let evidenceHit = false;
  for (const item of list) {
    const target = quotesOverlap(predicted?.targetQuote, item.target_quote);
    const source = quotesOverlap(predicted?.sourceQuote, item.source_quote);
    targetHit ||= target;
    evidenceHit ||= target && source;
  }
  return {targetHit, evidenceHit};
}
