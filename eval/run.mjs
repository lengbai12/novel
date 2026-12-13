// 用法：
//   node eval/run.mjs rules                       用人工标注的事实跑规则引擎（无需模型）
//   node eval/run.mjs b0 --dry-run                只打印第一例发给模型的内容，不联网
//   node eval/run.mjs b0                          用真实模型跑基线（会消耗额度）
// 密钥：优先读环境变量 API_KEY，其次读 ../../.secrets/opencode-go-key（可用 API_KEY_FILE 改路径）。
// 默认模型 deepseek-v4.1-flash、接口为本机转发 http://127.0.0.1:8790/v1（需先启动 local-proxy）。
// 其他环境变量：API_URL、PROVIDER（默认 openai）、MODEL、REASONING（默认 none）。
// --repeat N 每例重复 N 次；--only id 前缀过滤。密钥不会写入结果文件，也不会打印。
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {CHECK_SYSTEM} from '../src/consistency.js';
import {loadModelConfig} from './config.mjs';
import {buildSources, runBaseline} from './baseline.mjs';
import {checkCustody, evidenceList, validateCase} from './rules.mjs';
import {score, formatScore, formatBaselines, twoWayHit} from './metrics.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const args = process.argv.slice(2);
const mode = args[0];
const flag = name => args.includes(`--${name}`);
const option = (name, fallback) => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : fallback;
};

const cases = JSON.parse(await readFile(`${here}cases/custody.json`, 'utf8'))
  .filter(c => c.id.startsWith(option('only', '')));
const problems = cases.flatMap(validateCase);
if (problems.length) { console.error(problems.join('\n')); process.exit(1); }
if (!['rules', 'b0'].includes(mode) || !cases.length) {
  console.error('用法：node eval/run.mjs <rules|b0> [--dry-run] [--repeat N] [--only 前缀]');
  process.exit(2);
}

let records = [];
let name = mode;
let config = null;
let keyFile = '';
if (mode === 'rules') {
  records = cases.map(c => {
    const {predicted, findings} = checkCustody(c);
    const hits = findings.filter(f => f.verdict === predicted)
      .map(f => twoWayHit({targetQuote: f.target.quote, sourceQuote: f.source.quote}, evidenceList(c)));
    return {id: c.id, label: c.label, predicted, findings,
      targetHit: hits.some(h => h.targetHit), evidenceHit: hits.some(h => h.evidenceHit)};
  });
} else {
  const loaded = await loadModelConfig(here);
  config = loaded.config;
  keyFile = loaded.keyFile;
  if (flag('dry-run')) {
    const {sources} = buildSources(cases[0]);
    console.log(`system:\n${CHECK_SYSTEM}\n\nuser:\n${JSON.stringify({premise: cases[0].premise, target: 'target', sources}, null, 2)}`);
    console.log(`\n将使用：${config.api_url}  模型：${config.model}  共 ${cases.length} 例  密钥：${config.api_key ? '已提供' : '未提供（dry-run 不需要）'}`);
    process.exit(0);
  }
  if (!config.api_key) {
    console.error(`未找到 API Key：请把 Key 粘贴进 ${keyFile}，或设置环境变量 API_KEY`);
    process.exit(2);
  }
  name = `b0-${config.model.replace(/[^\w.-]+/g, '_')}`;
  const repeat = Number(option('repeat', 1));
  for (let round = 1; round <= repeat; round += 1) {
    for (const testCase of cases) {
      const record = await runBaseline(testCase, config);
      record.round = round;
      records.push(record);
      console.log(`[${round}/${repeat}] ${testCase.id}：人工 ${testCase.label} → 预测 ${record.predicted}${record.error ? `（${record.error}）` : ''}`);
    }
  }
}

const summary = score(records);
console.log(`\n${formatScore(name, summary)}\n\n${formatBaselines(records)}`);
await mkdir(`${here}results`, {recursive: true});
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const {api_key: _omit, ...safeConfig} = config ?? {};
const file = `${here}results/${name}-${stamp}.json`;
await writeFile(file, JSON.stringify({name, createdAt: new Date().toISOString(), config: config ? safeConfig : null, summary, records}, null, 2));
console.log(`\n结果已保存：${file}`);
