// 用法：node eval/score.mjs eval/results/a.json eval/results/b.json
// 并排比较多个结果文件，并列出各自判断与人工标注不同的案例。
import {readFile} from 'node:fs/promises';
import {formatScore, score} from './metrics.mjs';

const files = process.argv.slice(2);
if (!files.length) { console.error('用法：node eval/score.mjs <结果文件…>'); process.exit(2); }
for (const file of files) {
  const data = JSON.parse(await readFile(file, 'utf8'));
  console.log(formatScore(data.name, score(data.records)));
  const wrong = data.records.filter(r => r.label !== r.predicted);
  if (wrong.length) {
    console.log('\n与人工不一致：');
    for (const r of wrong) console.log(`- ${r.id}：人工 ${r.label} → 预测 ${r.predicted}${r.error ? `（${r.error}）` : ''}`);
  }
  console.log();
}
