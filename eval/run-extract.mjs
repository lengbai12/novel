// 抽取评测：让模型抽事件 → 规则判断，与人工事件和人工标签对照。
// 用法：node eval/run-extract.mjs [--only 前缀] [--dry-run]
// 模型、接口、密钥的设置与 run.mjs 相同（环境变量 MODEL / API_URL / PROVIDER / API_KEY，或本地密钥文件）。
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {loadModelConfig} from './config.mjs';
import {EXTRACT_SYSTEM, extractCase, summarizeExtraction} from './extract.mjs';
import {formatBaselines, formatScore, score} from './metrics.mjs';
import {validateCase} from './rules.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const args = process.argv.slice(2);
const only = args.includes('--only') ? args[args.indexOf('--only') + 1] : '';
const cases = JSON.parse(await readFile(`${here}cases/custody.json`, 'utf8')).filter(c => c.id.startsWith(only));
const problems = cases.flatMap(validateCase);
if (problems.length || !cases.length) { console.error(problems.join('\n') || '没有案例'); process.exit(1); }

const {config, keyFile} = await loadModelConfig(here);
if (args.includes('--dry-run')) {
  const first = cases[0];
  console.log(`system:\n${EXTRACT_SYSTEM}\n\nuser:\n${JSON.stringify({passages: first.passages.filter(p => p.scope !== 'later_original').map(({id, text}) => ({id, text}))}, null, 2)}`);
  console.log(`\n模型：${config.model}  接口：${config.api_url}  共 ${cases.length} 例`);
  process.exit(0);
}
if (!config.api_key) { console.error(`未找到 API Key：请粘贴进 ${keyFile}，或设置 API_KEY`); process.exit(2); }

const records = [];
for (const testCase of cases) {
  const record = await extractCase(testCase, config);
  records.push(record);
  console.log(`${testCase.id}：人工 ${testCase.label} → 预测 ${record.predicted}`
    + (record.error ? `（${record.error.slice(0, 80)}）` : `｜事件 人工 ${record.gold} 抽取 ${record.rawCount} 命中 ${record.tp}`));
}

const name = `extract-${config.model.replace(/[^\w.-]+/g, '_')}`;
const extraction = summarizeExtraction(records);
const pct = v => (v === null ? '—' : `${(v * 100).toFixed(0)}%`);
const endToEnd = score(records);
console.log(`\n## ${name}：抽取质量（${extraction.cases} 例，失败 ${extraction.failed}）`);
console.log(`- 事件级：精确率 ${pct(extraction.precision)} ｜ 召回率 ${pct(extraction.recall)} ｜ F1 ${pct(extraction.f1)}（命中 ${extraction.tp}，多抽 ${extraction.fp}，漏抽 ${extraction.fn}）`);
console.log('- 注意：人工事件只标了“做判断所需的最少事件”，不是穷尽标注，所以“多抽”不一定是抽错，精确率会被低估；请重点看召回率和最终判断。');
console.log(`- 命中事件中：人物正确 ${pct(extraction.actorAccuracy)} ｜ 交接对象/来源正确 ${pct(extraction.linkAccuracy)}`);
console.log(`- 模型共返回 ${extraction.rawEvents} 条事件，被丢弃：${JSON.stringify(extraction.dropped)}`);
console.log(`\n${formatScore(`${name}：抽取 + 规则 的最终判断`, endToEnd)}\n\n${formatBaselines(records)}`);
const wrong = records.filter(r => r.label !== r.predicted);
if (wrong.length) console.log(`\n与人工标签不一致：\n${wrong.map(r => `- ${r.id}：人工 ${r.label} → ${r.predicted}${r.error ? `（${r.error.slice(0, 60)}）` : ''}`).join('\n')}`);

await mkdir(`${here}results`, {recursive: true});
const {api_key: _omit, ...safeConfig} = config;
const file = `${here}results/${name}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
await writeFile(file, JSON.stringify({name, createdAt: new Date().toISOString(), config: safeConfig, extraction, summary: endToEnd, records}, null, 2));
console.log(`\n结果已保存：${file}`);
