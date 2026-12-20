#!/usr/bin/env node
// nts-tui セットアップ（独立ファイル）。`npm run setup` / `node install.mjs` で実行。
// やること: 1) ffplay 確認  2) npm install  3) npm run build  4) npm link（npx nts-tui 用）
import { spawnSync } from 'node:child_process';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const flags = new Set(process.argv.slice(2));

function run(cmd, params, cwd = root) {
  console.log(`\n$ ${cmd} ${params.join(' ')}`);
  const r = spawnSync(cmd, params, { cwd, stdio: 'inherit', shell: process.platform === 'win32' });
  if (r.status !== 0) {
    console.error(`\nfailed: ${cmd} ${params.join(' ')} (exit ${r.status ?? 'unknown'})`);
    process.exit(r.status ?? 1);
  }
  return r;
}

function has(command) {
  const flag = command === 'ffplay' ? '-version' : '--version';
  const shell = process.platform === 'win32';
  const candidates = command === 'ffplay'
    ? [command, 'C:\\Program Files\\ffmpg\\bin\\ffplay.exe', 'C:\\Program Files\\ffmpeg\\bin\\ffplay.exe']
    : [command];
  return candidates.some((c) => spawnSync(c, [flag], { stdio: 'ignore', shell }).status === 0);
}

function ffmpegHint() {
  if (process.platform === 'win32') return '  scoop install ffmpeg   または   winget install Gyan.FFmpeg';
  if (process.platform === 'darwin') return '  brew install ffmpeg';
  return '  apt install ffmpeg  /  dnf install ffmpeg  /  pacman -S ffmpeg';
}

function installFfmpeg() {
  if (process.platform === 'win32') {
    if (has('scoop')) run('scoop', ['install', 'ffmpeg']);
    else run('winget', ['install', '-e', '--id', 'Gyan.FFmpeg', '--accept-package-agreements', '--accept-source-agreements']);
  } else if (process.platform === 'darwin') {
    run('brew', ['install', 'ffmpeg']);
  } else {
    console.warn('  --install-ffmpeg は Linux では自動対応しません。' + ffmpegHint());
    return;
  }
  if (!has('ffplay')) console.warn('  ffplay がまだ PATH に見えません。新しいターミナルで再実行してください。');
}

console.log('== nts-tui setup ==');
console.log(`root: ${root}`);

if (!has('ffplay')) {
  console.warn('\n[warn] ffplay が PATH にありません。TUI の再生に必要です:');
  console.warn(ffmpegHint());
  if (flags.has('--install-ffmpeg')) installFfmpeg();
  else console.warn('  自動導入する場合は: node install.mjs --install-ffmpeg');
} else {
  console.log('[ok] ffplay あり');
}

run(npm, ['install', '--no-audit', '--no-fund']);
run(npm, ['run', 'build']);

console.log('\n$ npm link');
const linked = spawnSync(npm, ['link'], { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' });
if (linked.status !== 0) console.warn('[warn] npm link に失敗しました。手動で `npm link` を実行すると npx nts-tui が使えます。');

console.log('\n== done ==');
console.log('  npm run radio      # TUI 本体（Enter / 1 で NTS 1 を再生）');
console.log('  npx nts-tui        # 同じく TUI（npm 公開版 / link 済みなら）');
console.log('  npx nts-tui --mcp  # おまけ MCP server');
