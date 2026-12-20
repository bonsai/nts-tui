# nts-tui

NTS Radio をターミナルで聴く **スタンドアロン TUI** が本体です。MCP server は「おまけ」として同梱しています（`npm run mcp` / `dist/mcp.js`）。

## インストール

手順は README に埋め込まず、**独立スクリプト [`install.mjs`](./install.mjs)** にまとめています（ffplay 確認 → `npm install` → `npm run build` → `npm link`）。

### npm から（公開版）

```powershell
npx nts-tui            # TUI 本体
npx nts-tui --mcp      # おまけ MCP server
npx nts-tui --help     # ヘルプ
```

### リポジトリから

```powershell
git clone https://github.com/bonsai/nts-tui.git
cd nts-tui
npm run setup          # = node install.mjs
npm run radio          # = npm start = node dist/tui.js
```

`ffplay`（ffmpeg）が必要です。`install.mjs` が PATH とよくある設置先を確認します。無い場合は `node install.mjs --install-ffmpeg` で自動導入を試せます（Windows: scoop / winget、macOS: brew）。

## キー操作

| キー | 動作 |
|---|---|
| `↑` / `↓`, `k` / `j` | 局・番組を移動 |
| `Enter` / `Space` | 再生 / 停止 |
| `1`–`9` | 番号で即再生（1 = NTS 1、2 = NTS 2） |
| **`r`** | **ランダムに局を選んで再生** |
| **`s`** | **視聴スタッツ**（再生回数・時間帯・直近）を表示 / 戻る |
| **`v`** | **AA ビジュアライザ**（デコレーション波形）を表示 / 戻る |
| `S` | 現在曲をシャザムで識別（live のみ・約10秒録音） |
| `R` | 番組情報とストリームを再取得 |
| `+` / `-` | 音量 |
| `q` | 終了 |

ライブチャンネルは再生時に Icecast メタデータとシャザムで現在曲を取得し、Last.fm へ now playing / scrobble します（環境変数 `LASTFM_API_KEY` / `LASTFM_API_SECRET` / `LASTFM_SESSION_KEY`）。再生履歴は `~/.nts-tui/history.json` に保存されます（旧 `~/.nts-radio-mcp/history.json` は初回だけ読み継ぎます）。

## おまけ: MCP server

MCP は本体の付属機能です。TUI と同じ NTS API / 履歴 / 曲推定ロジック（`src/`）を共有しています。

```powershell
npm run mcp            # = node dist/mcp.js（stdio MCP server）
npx nts-tui --mcp      # 公開版 / link 済みならこちらでも可
```

OpenCode 等に登録する場合:

```json
{
  "mcp": {
    "nts-tui": {
      "type": "local",
      "command": ["node", "C:\\Users\\dance\\WORKSPACE\\repo\\nts-tui\\dist\\mcp.js"]
    }
  }
}
```

提供ツール: `nts_play` / `nts_stop` / `nts_status` / `nts_live_now` / `nts_stream_urls` / `nts_mixtapes` / `nts_search` / `nts_show_details` / `nts_show_episodes` / `nts_episode_tracklist` / `nts_resolve_stream` / `nts_scrobble_lastfm` / `nts_scrobble_listenbrainz` / `nts_now_playing_lastfm` / `nts_now_playing_listenbrainz` / `nts_lastfm_oauth_url` / `nts_lastfm_oauth_token`。

### AI からの操作フロー（MCP クライアント経由）

「今の気分に合う番組を探して再生して」が AI にそのまま任せられます:

1. `nts_live_now` / `nts_search` — 放送中・番組を探す
2. `nts_play` — 選局して再生（`source: "ch1"/"ch2"` or ストリーム URL・`volume` 0-100）
3. `nts_status` — 再生中の状態と現在曲（Icecast メタデータ）
4. `nts_stop` — 停止

- 再生はシステム全体で 1 スロット。TUI と MCP、複数クライアントが同時に鳴らしても
  既存の ffplay を引き取って差し替えるため二重再生にならない（~/.nts-tui/player.lock）
- MCP 経由の再生も `~/.nts-tui/history.json` に記録（stationKind: `mcp`）され、
  TUI の stats ビューに反映されます

## 構成

```
nts-tui/
├── src/
│   ├── tui.ts        # 本体（standalone TUI）
│   ├── mcp.ts        # おまけ（MCP server entry）
│   ├── api.ts / history.ts / icecast.ts / identify.ts / types.ts
├── bin/nts-tui.mjs   # npx エントリ
├── install.mjs       # 独立インストールスクリプト
├── dist/             # ビルド出力（git 管理外・npm には同梱）
├── package.json      # setup = install.mjs / start・radio = TUI / mcp = おまけ
└── README.md
```

- GitHub: `bonsai/nts-tui`（2026-12-20 に `bonsai/nts-radio-mcp` から改名）
- npm: `nts-tui`
- ローカル: `C:\Users\dance\WORKSPACE\repo\nts-tui`
