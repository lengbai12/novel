// 评测脚本共用的模型配置：密钥优先读环境变量，其次读本地密钥文件；不打印、不写入结果。
import {readFile, stat} from 'node:fs/promises';

export async function loadModelConfig(here) {
  const keyFile = process.env.API_KEY_FILE ?? `${here}../../.secrets/opencode-go-key`;
  let apiKey = process.env.API_KEY ?? '';
  if (!apiKey) {
    try {
      const info = await stat(keyFile);
      if (info.mode & 0o077) console.error(`警告：密钥文件权限过宽，建议 chmod 600 ${keyFile}`);
      apiKey = (await readFile(keyFile, 'utf8')).trim();
    } catch { /* 文件不存在时，由调用方按“未提供密钥”处理 */ }
  }
  return {
    keyFile,
    config: {
      provider: process.env.PROVIDER ?? 'openai',
      api_url: process.env.API_URL ?? 'http://127.0.0.1:8790/v1',
      model: process.env.MODEL ?? 'deepseek-v4.1-flash',
      reasoning_effort: process.env.REASONING ?? 'none',
      api_key: apiKey,
    },
  };
}
