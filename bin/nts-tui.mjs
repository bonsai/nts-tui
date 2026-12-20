#!/usr/bin/env node
// npx nts-tui のエントリ。ビルド済み dist を読み込むだけ。
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const arg = process.argv[2];

if (arg === '--help' || arg === '-h') {
  console.log(`nts-tui — NTS Radio standalone terminal player

  npx nts-tui           TUI 本体
  npx nts-tui --mcp     おまけ MCP server (stdio)
  npx nts-tui --help    このヘルプ

キー: ↑↓ move / Enter play-stop / r random / s stats / v aaviz / S shazam / R refresh / q quit`);
  process.exit(0);
}

const file = arg === '--mcp' ? 'mcp.js' : 'tui.js';
const entry = join(root, 'dist', file);

if (!existsSync(entry)) {
  console.error(`dist/${file} がありません。リポジトリ直利用なら \`npm run build\` を先に実行してください。`);
  process.exit(1);
}

await import(pathToFileURL(entry).href);
