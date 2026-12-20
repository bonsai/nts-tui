// ffplay を使う再生まわりの共通部品。TUI と MCP 両方から使う。
// - resolveFfplay: PATH に無い環境でも動くよう、よくある設置先を探索して ffplay を解決する
// - RadioPlayer: シングルスロット再生。ロックファイル (~/.nts-tui/player.lock) により
//   TUI / MCP のどちらが鳴らしてもシステム全体で 1 再生に収まる（既存 ffplay を引き取って差し替え）
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export function resolveFfplay(): string {
  const candidates = [
    'ffplay',
    join(homedir(), 'scoop', 'shims', 'ffplay.exe'),
    'C:\\Program Files\\ffmpg\\bin\\ffplay.exe',
    'C:\\Program Files\\ffmpeg\\bin\\ffplay.exe',
    '/usr/bin/ffplay',
    '/opt/homebrew/bin/ffplay',
  ];
  for (const c of candidates) {
    const r = spawnSync(c, ['-version'], { stdio: 'ignore' });
    if (r.status === 0) return c;
  }
  return 'ffplay'; // 見つからなければ既定（エラー表示は spawn の error で拾う）
}

export interface PlayStatus {
  playing: boolean;
  url?: string;
  label?: string;
  startedAt?: string;
  pid?: number;
}

export type PlayerOwner = 'tui' | 'mcp';

// --- ロックファイル（システム全体の single slot） ---

const LOCK_DIR = join(homedir(), '.nts-tui');
const LOCK_FILE = join(LOCK_DIR, 'player.lock');
// これより古いロックは暴走ゴミとみなして無視する（pid 再利用の誤 kill 防止）
const LOCK_MAX_AGE_MS = 12 * 60 * 60 * 1000;

interface PlayerLock {
  ffplayPid: number;
  ownerPid: number;
  owner: PlayerOwner;
  url: string;
  label: string;
  startedAt: string;
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function readLock(): (PlayerLock & { mtimeMs: number }) | null {
  try {
    if (!existsSync(LOCK_FILE)) return null;
    const mtimeMs = statSync(LOCK_FILE).mtimeMs;
    const lock = JSON.parse(readFileSync(LOCK_FILE, 'utf8')) as PlayerLock;
    if (typeof lock.ffplayPid !== 'number' || !lock.ffplayPid) return null;
    return { ...lock, mtimeMs };
  } catch {
    return null;
  }
}

/** ロックに記録された ffplay が生きていれば止める（TUI/MCP の区別なく引き取る） */
export function takeOverExistingPlayer(): void {
  const lock = readLock();
  if (!lock) return;
  if (Date.now() - lock.mtimeMs > LOCK_MAX_AGE_MS) return;
  if (lock.ffplayPid === process.pid) return; // 自プロセス自身は対象外
  if (pidAlive(lock.ffplayPid)) {
    try {
      process.kill(lock.ffplayPid);
    } catch {
      /* 既に死んでいる */
    }
  }
}

export class RadioPlayer {
  private ffplay = resolveFfplay();
  private proc: ChildProcess | null = null;
  private current: PlayStatus | null = null;
  private owner: PlayerOwner = 'mcp';
  // ffplay が自力で終了（mixtape 終了等）・外部（別 TUI/MCP）に kill されたときの通知
  onStopped: (() => void) | null = null;

  play(url: string, label: string, opts: { volume?: number; owner?: PlayerOwner } = {}): PlayStatus {
    if (opts.owner) this.owner = opts.owner;
    this.stop(); // 自分の前の再生（onStopped コールバックは出ない）
    takeOverExistingPlayer(); // 他プロセスの再生を引き取る

    const args = ['-nodisp', '-loglevel', 'quiet'];
    if (opts.volume !== undefined) {
      args.push('-volume', String(Math.max(0, Math.min(100, Math.round(opts.volume)))));
    }
    args.push(url);

    let proc: ChildProcess;
    try {
      proc = spawn(this.ffplay, args, { stdio: 'ignore' });
    } catch {
      this.proc = null;
      this.current = null;
      throw new Error('ffplay spawn failed (scoop install ffmpeg / PATH を確認)');
    }

    this.proc = proc;
    this.current = { playing: true, url, label, startedAt: new Date().toISOString(), pid: proc.pid };
    const onDeath = () => {
      if (this.proc !== proc) return; // 入れ替わった古い ffplay の死亡通知は無視
      this.proc = null;
      this.current = null;
      this.clearLockFor(proc.pid ?? 0);
      this.onStopped?.();
    };
    proc.on('exit', onDeath);
    proc.on('error', onDeath);
    this.writeLock(url, label, proc.pid ?? 0);
    return { ...this.current };
  }

  stop(): boolean {
    if (!this.proc) return false;
    const p = this.proc;
    this.proc = null;
    this.current = null;
    try {
      p.kill();
    } catch {
      /* 既に死んでいる */
    }
    this.clearLockFor(p.pid ?? 0);
    return true;
  }

  status(): PlayStatus {
    return this.current ?? { playing: false };
  }

  // MCP サーバ / TUI 終了時に孤児 ffplay とゴミロックを残さない
  dispose(): void {
    this.stop();
  }

  private writeLock(url: string, label: string, ffplayPid: number): void {
    try {
      mkdirSync(LOCK_DIR, { recursive: true });
      const lock: PlayerLock = {
        ffplayPid,
        ownerPid: process.pid,
        owner: this.owner,
        url,
        label,
        startedAt: new Date().toISOString(),
      };
      writeFileSync(LOCK_FILE, JSON.stringify(lock, null, 2), 'utf8');
    } catch {
      /* ロック書き込み失敗は再生に影響させない */
    }
  }

  /** この ffplay pid が指すロックだけ消す（他プロセスが引き取った新しいロックを壊さない） */
  private clearLockFor(ffplayPid: number): void {
    try {
      const lock = readLock();
      if (lock && lock.ffplayPid === ffplayPid) rmSync(LOCK_FILE);
    } catch {
      /* ignore */
    }
  }
}
