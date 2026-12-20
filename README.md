# nts-tui

NTS Radio をターミナルで聴く **スタンドアロン TUI** が本体です。MCP server は「おまけ」として同梱しています（`npm run mcp` / `dist/mcp.js`）。

## 起動（本体）

```powershell
cd C:\Users\dance\WORKSPACE\repo\nts-tui
npm install
npm run build
npm run radio          # = npm start = node dist/tui.js
```

`ffplay`（ffmpeg）が PATH に必要です。起動直後は停止状態なので **`Enter` または `1`** で NTS 1 を再生します。

| キー | 動作 |
|---|---|
| `↑` / `k`, `↓` / `j` | 局・番組を移動 |
| `Enter` / `Space` | 再生 / 停止 |
| `1`–`9` | 番号で即再生（1 = NTS 1、2 = NTS 2） |
| `r` | 番組情報とストリームを再取得 |
| `v` | ビジュアライザ切替 |
| `q` | 終了 |

その他: Infinite Mixtapes、Icecast メータデータ、曲推定、Last.fm の now playing / scrobble（環境変数 `LASTFM_API_KEY` / `LASTFM_API_SECRET` / `LASTFM_SESSION_KEY`）。再生履歴はローカルに保存されます。

## おまけ: MCP server

MCP は本体の付属機能です。TUI と同じ NTS API / 履歴 / 曲推定ロジック（`src/`）を共有しています。

```powershell
npm run mcp            # = node dist/mcp.js（stdio MCP server）
```

OpenCode 等に登録する場合:

```json
{
  "mcp": {
    "nts-radio": {
      "type": "local",
      "command": ["node", "C:\\Users\\dance\\WORKSPACE\\repo\\nts-tui\\dist\\mcp.js"]
    }
  }
}
```

提供ツール: `nts_live_now` / `nts_stream_urls` / `nts_mixtapes` / `nts_search` / `nts_show_details` / `nts_show_episodes` / `nts_episode_tracklist` / `nts_resolve_stream` / `nts_scrobble_lastfm` / `nts_scrobble_listenbrainz` / `nts_now_playing_lastfm` / `nts_now_playing_listenbrainz` / `nts_lastfm_oauth_url` / `nts_lastfm_oauth_token`。

## 構成

```
nts-tui/
├── src/
│   ├── tui.ts        # 本体（standalone TUI）
│   ├── mcp.ts        # おまけ（MCP server entry）
│   ├── api.ts / history.ts / icecast.ts / identify.ts / types.ts
├── dist/             # ビルド出力（git 管理外）
├── package.json      # start/radio = TUI、mcp = おまけ
└── README.md
```

- GitHub: `bonsai/nts-tui`（2026-12-20 に `bonsai/nts-radio-mcp` から改名）
- ローカル: `C:\Users\dance\WORKSPACE\repo\nts-tui`
