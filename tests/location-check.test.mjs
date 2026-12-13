import test from 'node:test';
import assert from 'node:assert/strict';
import {checkExplicitLocations} from '../src/location-check.js';

const check = text => checkExplicitLocations([{id: 'target', label: '目标章', text}]);

test('同一明示人物同时位于台上台下，报告可定位的两端引用', () => {
  const text = '灯亮了。舞者始终守在台下。同一时刻，舞者又在台上谢幕。';
  const [finding] = check(text);
  assert.equal(finding.certainty, 'conflict');
  assert.equal(text.slice(finding.evidence_offset, finding.evidence_offset + finding.evidence_quote.length), '舞者始终守在台下');
  assert.equal(text.slice(finding.target_offset, finding.target_offset + finding.target_quote.length), '同一时刻，舞者又在台上谢幕');
});

test('代词指代不足时降级；先后移动、他人、假设及跨段不告警', () => {
  assert.equal(check('舞者一直守在台下。与此同时，他在台上谢幕。')[0]?.certainty, 'uncertain');
  for (const text of ['舞者一直守在台下。后来舞者在台上谢幕。',
    '舞者一直守在台下。与此同时，琴师在台上谢幕。',
    '舞者一直守在台下。与此同时，舞者计划在台上谢幕。',
    '舞者一直守在台下。\n与此同时，舞者在台上谢幕。']) {
    assert.deepEqual(check(text), [], text);
  }
});
