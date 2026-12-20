// NTS TUI Radio - terminal radio player for NTS (live ch1/ch2 + infinite mixtapes)
// Plays via ffplay (ffmpeg). Keys: ↑↓ move, Enter play/stop, r random, s stats, v aaviz, S shazam, R refresh, q quit
import { spawn, spawnSync, ChildProcess } from 'child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { getLiveBroadcasts, getMixtapes, getStreamUrls, updateNowPlayingLastFm } from './api.js';
import { appendPlay, readHistory } from './history.js';
import { fetchIcecastMetadata } from './icecast.js';
import { identifyCurrentTrack, IdentifiedTrack } from './identify.js';
import { scrobbleToLastFm } from './api.js';

interface Station {
  kind: 'live' | 'mixtape';
  name: string;
  subtitle: string;
  url: string;
}

const state = {
  stations: [] as Station[],
  cursor: 0,
  playing: -1,
  player: null as ChildProcess | null,
  volume: 80,
  status: 'loading...',
  liveInfo: '' as string,
  offset: 0,
  view: 'list' as 'list' | 'stats' | 'viz',
  identifying: false,
  identifiedTrack: null as IdentifiedTrack | null,
};

let vizTimer: ReturnType<typeof setInterval> | null = null;

function decode(s: string): string {
  return s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
}

// PATH に無い環境でも動くよう、よくある設置先を探索して ffplay を解決する
function resolveFfplay(): string {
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
const FFPLAY = resolveFfplay();

const ANSI = {
  clear: '\x1B[2J\x1B[H',
  hide: '\x1B[?25l',
  show: '\x1B[?25h',
  dim: '\x1B[2m',
  bold: '\x1B[1m',
  cyan: '\x1B[36m',
  green: '\x1B[32m',
  magenta: '\x1B[35m',
  yellow: '\x1B[33m',
  red: '\x1B[31m',
  reset: '\x1B[0m',
};

async function buildStations(): Promise<void> {
  const streams = getStreamUrls();
const stations: Station[] = [
        { kind: 'live', name: 'NTS 1', subtitle: 'loading...', url: streams.channel1.icecast },
      ];
  try {
    const live = await getLiveBroadcasts();
    live.results.forEach((ch, i) => {
      const d = ch.now.embeds.details;
      if (stations[i]) {
        stations[i].subtitle = `${decode(ch.now.broadcast_title)} — ${d.name} [${d.genres.map(g => g.value).join(', ')}]`;
      }
    });
    state.liveInfo = live.results.map((ch, i) => `NTS ${i + 1}: ${decode(ch.now.broadcast_title)}`).join('  |  ');
  } catch {
    stations[0].subtitle = stations[1].subtitle = '(live info unavailable)';
  }
  try {
    const mixtapes = await getMixtapes();
    for (const m of mixtapes.results) {
      stations.push({
        kind: 'mixtape',
        name: `∞ ${decode(m.title)}`,
        subtitle: `${decode(m.subtitle)} — ${m.credits.map(c => c.name).join(', ')}`,
        url: m.audio_stream_endpoint,
      });
    }
  } catch {
    state.status = 'mixtape fetch failed';
  }
  state.stations = stations;
}

function stopPlayer(): void {
  if (state.player) {
    try { state.player.kill(); } catch {}
    state.player = null;
  }
  state.playing = -1;
}

function play(index: number): void {
  const st = state.stations[index];
  if (!st) return;
  stopPlayer();
  state.playing = index;
  state.status = `playing: ${st.name}`;
  state.identifiedTrack = null;
  try {
    state.player = spawn(FFPLAY, ['-nodisp', '-loglevel', 'quiet', '-autoexit', '-volume', String(state.volume), st.url], { stdio: 'ignore' });
    state.player.on('exit', () => {
      if (state.playing >= 0) { state.playing = -1; state.status = 'stopped'; render(); }
    });
    state.player.on('error', () => { state.playing = -1; state.status = 'ffplay not found (scoop install ffmpeg / PATH を確認)'; render(); });
  } catch {
    state.playing = -1;
    state.status = 'player spawn failed';
  }
  // Now Playing to Last.fm (uses LASTFM_* env vars; silent on failure)
  updateNowPlayingLastFm({}, { artist: 'NTS Radio', track: st.name + ' — ' + st.subtitle, album: 'nts-radio-mcp TUI', timestamp: Math.floor(Date.now() / 1000) })
    .catch(() => {});
  // 履歴記録
  appendPlay({ stationIndex: index, stationName: st.name, stationKind: st.kind, subtitle: st.subtitle });

  // ライブチャンネル: 自動で Icecast メタデータを取得して現在曲を表示
  if (st.kind === 'live') {
    const streams = getStreamUrls();
    const url = index === 0 ? streams.channel1.icecast : streams.channel2.icecast;
    state.status = `playing: ${st.name} (メタデータ取得中…)`;
    render();
    fetchIcecastMetadata(url).then((meta) => {
      if (meta && (meta.title || meta.artist)) {
        if (!state.identifiedTrack) {
          state.identifiedTrack = { title: meta.title ?? 'Unknown', artist: meta.artist ?? 'Unknown', source: 'icecast' };
          state.status = `playing: ${st.name} | 現在曲: ${meta.artist ?? ''} - ${meta.title ?? ''}`;
          render();
        }
      }
    }).catch(() => {});
    // シャザム識別をバックグラウンドで実行（結果があれば Icecast より優先）
    identifyCurrentTrack(index === 0 ? '1' : '2').then((track) => {
      if (track.source === 'shazam' && track.title !== 'Unknown') {
        state.identifiedTrack = track;
        state.status = `playing: ${st.name} | シャザム: ${track.artist} - ${track.title}`;
        render();
      }
      // バックグラウンド scrobble（Last.fm）
      scrobbleToLastFm({}, [{
        artist: track.artist,
        track: track.title,
        album: track.album,
        timestamp: Math.floor(Date.now() / 1000),
        chosenByUser: false,
      }]).catch(() => {});
    }).catch(() => {});
  }

  render();
}

function renderStats(): void {
  const history = readHistory();
  const cols = process.stdout.columns || 80;
  const rows = process.stdout.rows || 24;

  // 集計: 放送局別再生回数
  const byStation = new Map<string, number>();
  for (const h of history) {
    byStation.set(h.stationName, (byStation.get(h.stationName) || 0) + 1);
  }
  const stationRanking = Array.from(byStation.entries()).sort((a, b) => b[1] - a[1]).slice(0, 8);

  // 集計: 時間帯別（0-23時）
  const byHour = new Array(24).fill(0);
  for (const h of history) {
    const hour = new Date(h.ts).getHours();
    byHour[hour]++;
  }
  const maxHour = Math.max(...byHour) || 1;
  const maxStation = Math.max(...stationRanking.map(([, c]) => c)) || 1;

  const out: string[] = [];
  out.push(ANSI.clear + ANSI.hide);
  out.push(`${ANSI.bold}${ANSI.magenta} NTS RADIO — STATS ${ANSI.reset}${ANSI.dim}s で一覧に戻る  q で終了 ${ANSI.reset}`);
  out.push(`${ANSI.dim} 総再生回数: ${history.length}  ${ANSI.reset}`);
  out.push('');

  // 放送局別棒グラフ
  out.push(`${ANSI.bold}■ 放送局別再生回数${ANSI.reset}`);
  for (const [name, count] of stationRanking) {
    const barLen = Math.floor((count / maxStation) * 40);
    const bar = '█'.repeat(barLen);
    const padded = name.padEnd(22);
    out.push(`  ${ANSI.dim}${padded}${ANSI.reset} ${ANSI.green}${bar}${ANSI.reset} ${ANSI.bold}${count}${ANSI.reset}`);
  }
  out.push('');

  // 時間帯別棒グラフ
  out.push(`${ANSI.bold}■ 時間帯別再生回数${ANSI.reset}`);
  for (let h = 0; h < 24; h += 3) {
    const block = byHour.slice(h, h + 3);
    const blockSum = block.reduce((a, b) => a + b, 0);
    const barLen = Math.floor((blockSum / maxHour) * 40);
    const bar = '█'.repeat(barLen);
    const label = `${String(h).padStart(2, '0')}:00–${String(h + 2).padStart(2, '0')}:00`.padEnd(14);
    out.push(`  ${ANSI.dim}${label}${ANSI.reset} ${ANSI.yellow}${bar}${ANSI.reset} ${ANSI.bold}${blockSum}${ANSI.reset}`);
  }
  out.push('');

  // 直近 10 件
  out.push(`${ANSI.bold}■ 直近再生${ANSI.reset}`);
  const recent = history.slice(-10).reverse();
  for (const h of recent) {
    const when = new Date(h.ts).toLocaleString('ja-JP', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
    out.push(`  ${ANSI.dim}${when}${ANSI.reset}  ${h.stationName}`);
  }
  out.push('');

  out.push(` ${ANSI.bold}${state.status}${ANSI.reset}   ${ANSI.dim}vol: ${state.volume}${ANSI.reset}`);
  process.stdout.write(out.join('\r\n') + '\r\n');
}

function renderAaViz(): void {
  const cols = Math.max(24, Math.min(64, (process.stdout.columns || 80) - 4));
  const rows = 10;
  const t = Date.now() / 220;
  const active = state.playing >= 0;
  const vol = state.volume / 100;
  const st = active ? state.stations[state.playing] : null;

  const out: string[] = [];
  out.push(ANSI.clear + ANSI.hide);
  out.push(`${ANSI.bold}${ANSI.magenta} NTS RADIO — AA VISUALIZER ${ANSI.reset}${ANSI.dim}v 一覧  s stats  q 終了 ${ANSI.reset}`);
  out.push(`${ANSI.dim}${st ? `playing: ${st.name}` : 'stopped'}${ANSI.reset}   ${ANSI.dim}vol ${state.volume}${ANSI.reset}`);
  out.push('');

  for (let r = rows; r >= 1; r--) {
    let line = '';
    for (let c = 0; c < cols; c++) {
      const band = c / cols;
      const wave = (Math.sin(t + c * 0.45) + Math.sin(t * 0.6 + c * 0.17) * 0.6 + Math.sin(t * 1.9 + band * 18) * 0.4) / 2;
      const envelope = 1 - band * 0.5;
      const level = active ? Math.max(0, Math.min(1, (0.55 + wave * 0.4) * envelope * vol)) : 0.04;
      const h = Math.round(level * rows);
      line += h >= r ? (r >= rows - 1 ? '@' : r >= rows / 2 ? '#' : '+') : ' ';
    }
    out.push(` ${ANSI.green}${line}${ANSI.reset}`);
  }
  out.push('');
  if (state.identifiedTrack) {
    const t2 = state.identifiedTrack;
    out.push(` ${ANSI.cyan}${t2.title ?? 'Unknown'}${ANSI.reset} / ${ANSI.magenta}${t2.artist ?? 'Unknown'}${ANSI.reset}`);
  }
  out.push(` ${ANSI.bold}${state.status}${ANSI.reset}   ${ANSI.dim}※ デコレーション波形（再生状態・音量に連動）${ANSI.reset}`);
  process.stdout.write(out.join('\r\n') + '\r\n');
}

function setView(view: 'list' | 'stats' | 'viz'): void {
  if (state.view === 'viz' && view !== 'viz' && vizTimer) {
    clearInterval(vizTimer);
    vizTimer = null;
  }
  state.view = view;
  if (view === 'viz' && !vizTimer) {
    vizTimer = setInterval(() => { if (state.view === 'viz') render(); }, 120);
  }
  render();
}

function render(): void {
  if (state.view === 'stats') {
    renderStats();
    return;
  }
  if (state.view === 'viz') {
    renderAaViz();
    return;
  }
  const rows = process.stdout.rows || 24;
  const listH = Math.max(5, rows - 7);
  // keep cursor visible
  if (state.cursor < state.offset) state.offset = state.cursor;
  if (state.cursor >= state.offset + listH) state.offset = state.cursor - listH + 1;

  const out: string[] = [];
  out.push(ANSI.clear + ANSI.hide);
  out.push(`${ANSI.bold}${ANSI.magenta} NTS RADIO ${ANSI.reset}${ANSI.dim}tui  |  ↑↓ move  Enter play/stop  r random  s stats  v aaviz  S shazam  R refresh  q quit  ${ANSI.reset}`);
  out.push(`${ANSI.dim} ${state.liveInfo || ''}${ANSI.reset}`);
  out.push('');
  for (let i = state.offset; i < Math.min(state.offset + listH, state.stations.length); i++) {
    const s = state.stations[i];
    const sel = i === state.cursor;
    const now = i === state.playing;
    const marker = now ? `${ANSI.green}▶${ANSI.reset}` : ' ';
    const pointer = sel ? `${ANSI.cyan}>${ANSI.reset}` : ' ';
    const name = (sel ? ANSI.bold + ANSI.cyan : '') + s.name.padEnd(24) + ANSI.reset;
    const line = ` ${pointer}${marker} ${name} ${ANSI.dim}${s.subtitle.slice(0, Math.max(10, process.stdout.columns || 80) - 34)}${ANSI.reset}`;
    out.push(line);
  }
  out.push('');
  // 現在曲推定結果
  if (state.identifiedTrack) {
    const t = state.identifiedTrack;
    out.push(`${ANSI.bold}■ 現在曲 (Icecast)${ANSI.reset}`);
    out.push(`  ${ANSI.cyan}${t.title ?? 'Unknown'}${ANSI.reset} / ${ANSI.magenta}${t.artist ?? 'Unknown'}${ANSI.reset}`);
    out.push('');
  }
  out.push(` ${ANSI.bold}${state.status}${ANSI.reset}   ${ANSI.dim}vol: ${state.volume}${ANSI.reset}`);
  process.stdout.write(out.join('\r\n') + '\r\n');
}

function onKey(buf: Buffer): void {
  const s = buf.toString();
  if (s === 'q' || s === 'Q' || s === '\x03' || s === '\x1B\x1B' || s === '\x1B') { shutdown(0); return; }
  if (s === '\x1B[A' || s === 'k') { state.cursor = (state.cursor - 1 + state.stations.length) % state.stations.length; render(); return; }
  if (s === '\x1B[B' || s === 'j') { state.cursor = (state.cursor + 1) % state.stations.length; render(); return; }
  if (s === '\x1B[C' || s === '+') { state.volume = Math.min(100, state.volume + 5); if (state.playing >= 0) play(state.playing); else render(); return; }
  if (s === '\x1B[D' || s === '-') { state.volume = Math.max(0, state.volume - 5); if (state.playing >= 0) play(state.playing); else render(); return; }
  // r = ランダム再生（R = 番組情報の再取得）
  if (s === 'r') {
    if (!state.stations.length) return;
    let i = Math.floor(Math.random() * state.stations.length);
    if (state.stations.length > 1 && i === state.playing) i = (i + 1) % state.stations.length;
    state.cursor = i;
    play(i);
    return;
  }
  if (s === 'R') { state.status = 'refreshing...'; render(); buildStations().then(() => { state.status = state.playing >= 0 ? `playing: ${state.stations[state.playing].name}` : 'ready'; render(); }); return; }
  // s = 視聴スタッツ、v = AA ビジュアライザ（S はシャザム）
  if (s === 's') { setView(state.view === 'stats' ? 'list' : 'stats'); return; }
  if (s === 'v' || s === 'V') { setView(state.view === 'viz' ? 'list' : 'viz'); return; }
  if (s === 'S') {
    const st = state.stations[state.playing];
    if (!st || st.kind !== 'live') { state.status = 'live チャンネルのみ識別対象'; render(); return; }
    state.identifying = true;
    state.status = 'シャザム 識別中… (10秒録音)';
    render();
    identifyCurrentTrack(state.playing === 0 ? '1' : '2').then((track) => {
      state.identifying = false;
      if (track.source === 'shazam' && track.title !== 'Unknown') {
        state.identifiedTrack = track;
        state.status = `シャザム: ${track.artist} - ${track.title}`;
      } else {
        state.status = 'シャザム: 一致なし';
      }
      render();
    }).catch(() => {
      state.identifying = false;
      state.status = 'シャザム エラー';
      render();
    });
    return;
  }
  if (s === '\r' || s === '\n' || s === ' ') {
    if (state.playing === state.cursor) { stopPlayer(); state.status = 'stopped'; render(); }
    else play(state.cursor);
    return;
  }
  // number keys 1-9 quick play live/mixtape
  const n = parseInt(s, 10);
  if (!isNaN(n) && n >= 1 && n <= 9 && state.stations[n - 1]) { state.cursor = n - 1; play(n - 1); return; }
}

function shutdown(code: number): void {
  if (vizTimer) { clearInterval(vizTimer); vizTimer = null; }
  stopPlayer();
  process.stdout.write(ANSI.show + '\x1B[0m');
  try { process.stdin.setRawMode(false); } catch {}
  process.stdin.pause();
  process.exit(code);
}

async function main(): Promise<void> {
  if (process.stdin.isTTY) process.stdin.setRawMode(true);
  process.stdin.resume();
  process.stdin.on('data', onKey);
  process.stdout.on('resize', render);
  process.on('SIGINT', () => shutdown(0));
  await buildStations();
  state.status = 'ready — Enter to play';
  render();
}

main().catch((e) => { shutdown(1); console.error(e); });
