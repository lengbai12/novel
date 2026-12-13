import test from 'node:test';
import assert from 'node:assert/strict';
import {checkSources, validateFindings, confirmedFeedback} from '../src/consistency.js';

const target = '旅人撑开蓝伞离开。';
const source = '旅人把蓝伞交给守门人。';
const sources = checkSources([{number:1,title:'院门',text:source}, {number:2,title:'原作后续',text:'禁止泄露的后续'}],
  [{number:1,title:'交谈',text:'旅人仍在廊下。'}, {number:2,title:'未来IF',text:'禁止泄露的IF后续'}], 1, 2, target);
const finding = {category:'custody',certainty:'conflict',target_quote:target,source_id:'original-1',evidence_quote:source,reason:'缺少取回蓝伞的交接动作'};

test('证据边界只包含分叉前原作、此前 IF 和目标章', () => {
  assert.deepEqual(sources.map(s => s.id), ['original-1','if-1','target']);
  assert.equal(JSON.stringify(sources).includes('禁止泄露'), false);
});
test('明确冲突保留双方逐字引用和可定位位置', () => {
  const [result] = validateFindings({findings:[finding]}, sources);
  assert.equal(result.target_offset,0);
  assert.equal(result.evidence_offset,0);
  assert.equal(result.source_label,'原作第 1 章 · 院门');
});
test('虚构依据、错误目标引用和无效分类被拒绝', () => {
  for (const patch of [{source_id:'original-2'},{target_quote:'他拿走红伞'}, {evidence_quote:'凭空依据'}, {category:'quality'}]) {
    assert.throws(() => validateFindings({findings:[{...finding,...patch}]}, sources), /无法在正文中定位/);
  }
});
test('接受空问题列表协议（不代表已验证模型语义效果）', () => {
  // 此处验证空结果协议；模型是否正确判断由固定案例人工复核，不冒充语义效果测试。
  assert.deepEqual(validateFindings({findings:[]}, sources), []);
});
test('证据不足保留区别，确认反馈不包含驳回条目', () => {
  const items = validateFindings({findings:[finding,{...finding,certainty:'uncertain',reason:'可能省略取回动作'}]},sources);
  const feedback = confirmedFeedback(items,{1:'confirmed',2:'rejected'});
  assert.match(feedback,/缺少取回蓝伞/);
  assert.equal(feedback.includes('可能省略'),false);
});
test('无效目标、异常结果和过量条目明确拒绝', () => {
  assert.throws(() => checkSources([],[],0,1,target));
  assert.throws(() => checkSources([],[],1,1,''));
  assert.throws(() => validateFindings({},sources));
  assert.throws(() => validateFindings({findings:Array(13).fill(finding)},sources));
});
