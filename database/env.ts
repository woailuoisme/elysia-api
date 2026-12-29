import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * 轻量加载 `.env` 文件到 `process.env`（仅用于 Drizzle Kit / CLI / 本地开发）。
 * 已存在的环境变量不会被覆盖，与 build.ts 的 autoloadDotenv: false 保持一致。
 */
export function loadDotenvFile(filePath = '.env'): void {
  const fullPath = resolve(process.cwd(), filePath);
  if (!existsSync(fullPath)) {
    return;
  }

  const content = readFileSync(fullPath, 'utf8');
  for (const rawLine of content.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) {
      continue;
    }

    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) {
      continue;
    }

    const key = line
      .slice(0, eqIndex)
      .trim()
      .replace(/^export\s+/u, '');
    if (!key || process.env[key] !== undefined) {
      continue;
    }

    let value = line.slice(eqIndex + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      const quote = value[0];
      value = value.slice(1, -1);
      if (quote === '"') {
        value = value.replace(/\\n/gu, '\n').replace(/\\r/gu, '\r').replace(/\\"/gu, '"');
      }
    } else {
      const commentIndex = value.indexOf(' #');
      if (commentIndex >= 0) {
        value = value.slice(0, commentIndex).trim();
      }
    }

    process.env[key] = value;
  }
}
