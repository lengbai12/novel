import test from 'node:test';
import {confirmedScanText} from '../src/scan-view.js';

test('人工核对独立于模型复核，复制包含两端位置', () => {
  const rows = [{id: 1, item: '蓝伞', reason: '待核对', target_label: '第3章', target_offset: 8,
    target_quote: '撑伞', source_label: '第1章', evidence_offset: 0, evidence_quote: '交伞'}, {id: 2}, {id: 3, reviewed: true}];
  const marks = {1: 'confirmed', 2: 'rejected'};
  assert.deepEqual(filterScanFindings(rows, {unmarkedOnly: true, marks}), [rows[2]]);
  assert.match(confirmedScanText(rows, marks), /第3章（偏移 8）「撑伞」\n前文：第1章（偏移 0）「交伞」$/);
});
import assert from 'node:assert/strict';
import {countScanKinds, filterScanFindings, scanFindingKind, sortScanFindings} from '../src/scan-view.js';

const items = [
  {id: 1, item: '手机', certainty: 'uncertain', uncertainty_kind: 'time_gap', distance_layer: 'D3', target_chapter: 2, target_offset: 0},
  {id: 2, item: '定制木匣', certainty: 'uncertain', uncertainty_kind: 'identity', distance_layer: 'D1', target_chapter: 3, target_offset: 5, reviewed: true},
  {id: 3, item: '手机', certainty: 'conflict', uncertainty_kind: undefined, distance_layer: 'D3', target_chapter: 4, target_offset: 0},
  {id: 4, item: '钢笔', certainty: 'uncertain', uncertainty_kind: 'proof_conditions', distance_layer: 'D2', target_chapter: 1, target_offset: 9},
];

test('候选排序：冲突置顶、具体物品优先于通用物品、近距优先，可按章节切换', () => {
  assert.deepEqual(sortScanFindings(items).map(x => x.id), [3, 2, 4, 1]);
  assert.deepEqual(sortScanFindings(items, 'chapter').map(x => x.id), [4, 1, 2, 3]);
  assert.deepEqual(sortScanFindings(items, 'reason').map(x => x.id)[0], 3);
});

test('候选分类与筛选不修改原数组，冲突不受隐藏通用物品影响', () => {
  const counts = countScanKinds(items);
  assert.equal(counts.all, 4);
  assert.equal(counts.conflict, 1);
  assert.equal(counts.time_gap, 1);
  assert.equal(counts.review_uncertain, 1);
  assert.equal(counts.proof_conditions, 1);
  assert.deepEqual(filterScanFindings(items, {hideGeneric: true}).map(x => x.id), [2, 3, 4]);
  assert.deepEqual(filterScanFindings(items, {reviewedOnly: true}).map(x => x.id), [2]);
  assert.deepEqual(filterScanFindings(items, {kind: 'time_gap'}).map(x => x.id), [1]);
  assert.equal(scanFindingKind(items[2]), 'conflict');
  assert.equal(scanFindingKind({certainty: 'uncertain', uncertainty_kind: 'unknown_kind'}), 'other');
});
