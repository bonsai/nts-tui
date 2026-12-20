// ffplay を使う再生まわりの共通部品。TUI と MCP 両方から使う。
// - resolveFfplay: PATH に無い環境でも動くよう、よくある設置先を探索して ffplay を解決する
// - RadioPlayer: シングルスロット再生（新しい play は既存 ffplay を kill して差し替え）
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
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
    const r = spawnSync(c, ['-version'], { stdio: 'ignore', shell: process.platform === 'win32' });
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

export class RadioPlayer {
  private ffplay = resolveFfplay();
  private proc: ChildProcess | null = null;
  private current: PlayStatus | null = null;

  play(url: string, label: string, volume?: number): PlayStatus {
    this.stop();
    const args = ['-nodisp', '-loglevel', 'quiet'];
    if (volume !== undefined) {
      args.push('-volume', String(Math.max(0, Math.min(100, Math.round(volume)))));
    }
    args.push(url);
    try {
      this.proc = spawn(this.ffplay, args, { stdio: 'ignore' });
    } catch {
      this.proc = null;
      this.current = null;
      throw new Error('ffplay spawn failed (scoop install ffmpeg / PATH を確認)');
    }
    this.current = { playing: true, url, label, startedAt: new Date().toISOString(), pid: this.proc.pid };
    this.proc.on('exit', () => { this.proc = null; this.current = null; });
    this.proc.on('error', () => { this.proc = null; this.current = null; });
    return this.current;
  }

  stop(): boolean {
    if (!this.proc) return false;
    try { this.proc.kill(); } catch { /* already dead */ }
    this.proc = null;
    this.current = null;
    return true;
  }

  status(): PlayStatus {
    return this.current ?? { playing: false };
  }

  // MCP サーバ終了時に孤児 ffplay を残さないための後始末
  dispose(): void {
    this.stop();
  }
}
