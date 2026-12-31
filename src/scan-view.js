// Pure display helpers for original-scan findings. They never modify findings or rule results.
export const SCAN_KIND_OPTIONS = [
  {value: 'all', label: '全部'},
  {value: 'conflict', label: '疑似明确冲突'},
  {value: 'time_gap', label: '时间间隔'},
  {value: 'proof_conditions', label: '证明条件'},
  {value: 'identity', label: '身份/同一性'},
  {value: 'evidence_distance', label: '远距线索'},
  {value: 'retrieval_evidence', label: '找回证据'},
  {value: 'review_uncertain', label: '复核后仍待核对'},
  {value: 'other', label: '其他规则线索'},
];

const GENERIC_ITEMS = new Set([
  '手机', '蓝牙耳机', '耳机', '手枪', '枪', '枪械', '匕首', '刀', '电话', '对讲机',
  '通讯器', '金条', '阅读器', '基因药剂', '钥匙', '门卡', '身份证', '银行卡', '钱包',
]);

const KNOWN_SCAN_KINDS = new Set(SCAN_KIND_OPTIONS.map(opt => opt.value));

export function scanFindingKind(item) {
  if (!item) return 'other';
  if (item.certainty === 'conflict') return 'conflict';
  if (item.reviewed) return 'review_uncertain';
  return KNOWN_SCAN_KINDS.has(item.uncertainty_kind) ? item.uncertainty_kind : 'other';
}

export function isGenericScanItem(item) {
  return GENERIC_ITEMS.has(String(item || '').trim());
}

const DISTANCE_RANK = {D0: 0, D1: 1, D2: 2, D3: 3};

export function sortScanFindings(findings, mode = 'priority') {
  const list = [...(findings || [])];
  const chapterCompare = (a, b) => (a.target_chapter ?? 1e9) - (b.target_chapter ?? 1e9)
    || (a.target_offset ?? 0) - (b.target_offset ?? 0) || (a.id ?? 0) - (b.id ?? 0);
  if (mode === 'chapter') return list.sort(chapterCompare);
  if (mode === 'reason') {
    const order = new Map(SCAN_KIND_OPTIONS.map((opt, index) => [opt.value, index]));
    return list.sort((a, b) => (order.get(scanFindingKind(a)) ?? 99) - (order.get(scanFindingKind(b)) ?? 99)
      || chapterCompare(a, b));
  }
  return list.sort((a, b) => {
    const conflict = (b.certainty === 'conflict' ? 1 : 0) - (a.certainty === 'conflict' ? 1 : 0);
    if (conflict) return conflict;
    const generic = (isGenericScanItem(a.item) ? 1 : 0) - (isGenericScanItem(b.item) ? 1 : 0);
    if (generic) return generic;
    const distance = (DISTANCE_RANK[a.distance_layer] ?? 4) - (DISTANCE_RANK[b.distance_layer] ?? 4);
    if (distance) return distance;
    const span = (a.evidence_span ?? 1e9) - (b.evidence_span ?? 1e9);
    if (span) return span;
    const reviewed = (b.reviewed ? 1 : 0) - (a.reviewed ? 1 : 0);
    if (reviewed) return reviewed;
    return chapterCompare(a, b);
  });
}

export function countScanKinds(findings) {
  const counts = Object.fromEntries(SCAN_KIND_OPTIONS.map(opt => [opt.value, 0]));
  for (const item of findings || []) {
    const kind = scanFindingKind(item);
    counts[kind] = (counts[kind] || 0) + 1;
    counts.all += 1;
  }
  return counts;
}

export function confirmedScanText(findings, marks) {
  return findings.filter(item => marks[item.id] === 'confirmed').map(item => [
    `${item.item} · ${item.reason}`,
    `目标：${item.target_label}（偏移 ${item.target_offset}）「${item.target_quote}」`,
    `前文：${item.source_label}（偏移 ${item.evidence_offset}）「${item.evidence_quote}」`,
  ].join('\n')).join('\n\n');
}

export function filterScanFindings(findings, filters = {}) {
  const {kind = 'all', reviewedOnly = false, hideGeneric = false} = filters;
  return (findings || []).filter(item => {
    if (filters.unmarkedOnly && filters.marks?.[item.id]) return false;
    if (kind !== 'all' && scanFindingKind(item) !== kind) return false;
    if (reviewedOnly && !item.reviewed) return false;
    if (hideGeneric && isGenericScanItem(item.item) && item.certainty !== 'conflict') return false;
    return true;
  });
}
