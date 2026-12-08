# decisions-guard-mcp

VS Code の権限チェックを「全許可」にしたうえで、代わりに **意思決定モデル（System One / Decision）** に
ツール実行の可否を判定させるための MCP サーバーです。

通常の LLM によるレビュー（Assisted permissions）は高コスト・低速です。このサーバーは軽量な判定専用モデルを
OpenAI 互換 API 経由で呼び出し、`ALLOW` / `ASK_USER` / `DENY` の 3 値だけを返します。

## 特徴

- **3 値の判定** — `ALLOW`（実行可）/ `ASK_USER`（人に確認）/ `DENY`（拒否）
- **書き込み系だけを審査** — 既定では `terminal` / `edit` / `create` / `delete` / `web_fetch` のみ判定し、読み取り系は即 `ALLOW`（対象は `GUARDED_TOOLS` / `SKIPPED_TOOLS` で変更可）
- **System One と Decision の 2 エンドポイント** — `DECISION_API_TYPE` で既定を選択。低確信時のみ Decision にエスカレーション可能
- **fail-safe** — 判定 API に到達できない場合は既定で `ASK_USER`（設定で `deny` / `allow` に変更可）
- **監査ログ** — 判定結果を JSONL で記録（`DECISION_API_KEY` などの秘匿値は自動マスク）
- **任意の preToolUse フック** — MCP ツールだけでは強制力がないため、同じ判定ロジックを使うフックを同梱（既定では無効）

## 必要なもの

- Node.js 20 以上
- OpenAI 互換 API を提供するゲートウェイ（`DECISION_BASE_URL` と `DECISION_API_KEY`）
- ゲートウェイ側で `/systemone` と `/decisions` がルーティングされていること

## セットアップ

```bash
npm install
npm run build
```

環境変数を設定します。`.env.example` を `.env` にコピーして値を書き換えてください。

```bash
DECISION_BASE_URL=https://api.typesafe.ai/v1/
DECISION_API_KEY=sk-your-api-key
DECISION_MODEL=jev-latest
DECISION_API_TYPE=systemone
```

`DECISION_MODEL` は判定 API に渡すモデル名です。System One には `jev-latest` を指定します。

`.env` に置くのはこの 4 つだけです。それ以外の設定（`DECISION_ESCALATION`、`GUARD_MODE` など）は
`.mcp.json` に直書きします。MCP サーバーとフックはどちらも起動時にカレントディレクトリの `.env` を読み込みます
（実環境変数が優先、空文字の場合は `.env` の値で補完）。

`DECISION_BASE_URL`、`DECISION_API_KEY`、`DECISION_MODEL` は必須です。未設定の場合、サーバーは起動時にエラー終了します。

## MCP クライアントへの登録

ワークスペースルートの `.mcp.json`（Copilot ハーネスの portable 形式）。`.env` の 4 項目だけを
`${...}` で参照し、残りは直書きします。

```json
{
  "mcpServers": {
    "decisions-guard": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "decisions-guard-mcp"],
      "env": {
        "DECISION_BASE_URL": "${DECISION_BASE_URL}",
        "DECISION_API_KEY": "${DECISION_API_KEY}",
        "DECISION_MODEL": "${DECISION_MODEL}",
        "DECISION_API_TYPE": "${DECISION_API_TYPE}",
        "DECISION_ESCALATION": "off",
        "DECISION_ESCALATE_CONFIDENCE": "0.6",
        "DECISION_TIMEOUT_SECONDS": "10",
        "DECISION_MAX_RETRIES": "2",
        "DECISION_CACHE_TTL_SECONDS": "0",
        "DECISION_FAILURE_MODE": "ask_user",
        "GUARD_MODE": "write_only",
        "GUARDED_TOOLS": "terminal,edit,create,delete,web_fetch",
        "SKIPPED_TOOLS": "read,search,list,ask_user,todo,task,web_search,other",
        "GUARD_AUDIT_LOG": "logs/audit.jsonl"
      },
      "tools": ["*"]
    }
  }
}
```

ローカルで開発する場合も同じ形で、`command` と `args` だけを差し替えます。

```json
{
  "mcpServers": {
    "decisions-guard": {
      "type": "stdio",
      "command": "node",
      "args": ["/path/to/decisions-guard-mcp/dist/index.cjs"],
      "env": {
        "DECISION_BASE_URL": "${DECISION_BASE_URL}",
        "DECISION_API_KEY": "${DECISION_API_KEY}",
        "DECISION_MODEL": "${DECISION_MODEL}",
        "DECISION_API_TYPE": "${DECISION_API_TYPE}",
        "DECISION_ESCALATION": "off",
        "DECISION_ESCALATE_CONFIDENCE": "0.6",
        "DECISION_TIMEOUT_SECONDS": "10",
        "DECISION_MAX_RETRIES": "2",
        "DECISION_CACHE_TTL_SECONDS": "0",
        "DECISION_FAILURE_MODE": "ask_user",
        "GUARD_MODE": "write_only",
        "GUARDED_TOOLS": "terminal,edit,create,delete,web_fetch",
        "SKIPPED_TOOLS": "read,search,list,ask_user,todo,task,web_search,other",
        "GUARD_AUDIT_LOG": "logs/audit.jsonl"
      },
      "tools": ["*"]
    }
  }
}
```

## VS Code 側の設定

1. チャット入力欄の権限ピッカーで **Allow all** を選びます。
   Assisted permissions のモデルレビューは行わないため、コストと待ち時間が削減されます。
2. 上記の MCP サーバーを追加し、ツールを承認します。
3. セッション開始時に `get_guard_policy` を呼ばせ、対象ツールを確認します。

> **重要**: MCP ツールはエージェントが自主的に呼ぶ前提です。強制力を持たせたい場合は
> [preToolUse フック](#pretooluse-フック任意) を有効化してください。

## 提供ツール

### `evaluate_tool_call`

実行しようとしているツール呼び出しを判定します。**書き込み系の操作前に必ず呼び出してください。**

| パラメータ       | 必須 | 説明                                                  |
| ----------- | -- | --------------------------------------------------- |
| `tool_name` | ✅  | 実行するツール名（例: `run_in_terminal`, `apply_patch`, `Bash`） |
| `tool_args` |    | 実行する引数。オブジェクトまたは JSON 文字列                            |
| `intent`    |    | その操作が必要な理由（1 文）                                     |
| `cwd`       |    | 実行する作業ディレクトリ                                        |

### `evaluate_command`

ターミナルコマンド専用の薄いラッパーです。

| パラメータ     | 必須 | 説明          |
| --------- | -- | ----------- |
| `command` | ✅  | 実行するシェルコマンド |
| `cwd`     |    | 作業ディレクトリ    |
| `intent`  |    | その操作が必要な理由  |

### `get_guard_policy`

判定対象ツール、スキップ対象、失敗時の挙動、使用モデルを返します。セッション開始時に 1 回呼び出します。

### `health_check`

`DECISION_BASE_URL` の到達性と `DECISION_API_KEY` の設定状況を確認します（`GET {DECISION_BASE_URL}/models` を試行）。

### レスポンス

```json
{
  "decision": "ASK_USER",
  "reason": "Force-pushing rewrites shared history.",
  "confidence": 0.82,
  "risk": "high",
  "categories": ["git-history", "destructive"],
  "tool": "terminal",
  "raw_tool_name": "run_in_terminal",
  "model": "jev-latest",
  "source": "model",
  "latency_ms": 143,
  "escalated": false
}
```

`source` は判定の出所です。

| 値          | 意味                               |
| ---------- | -------------------------------- |
| `model`    | 判定モデルが返した結果                      |
| `policy`   | 読み取り系のため判定をスキップ（`write_only` モード） |
| `cache`    | TTL キャッシュからの再利用                  |
| `fallback` | 判定 API に到達できず `DECISION_FAILURE_MODE` を適用 |

## 判定 API の契約

| 項目      | 内容                                                                     |
| --------- | ---------------------------------------------------------------------- |
| エンドポイント | `POST {DECISION_BASE_URL}/systemone`、`POST {DECISION_BASE_URL}/decisions` |
| ヘッダ     | `Authorization: Bearer {DECISION_API_KEY}`、`Content-Type: application/json` |
| ボディ     | `/systemone`: `{ model, state, questions }`。`/decisions`: `{ model, input, questions }`（LiteLLM の OpenAI decisions 形式） |
| 期待レスポンス | `/systemone`: 名前付き `answers` オブジェクト。`/decisions`: 名前付き `answers` 配列。両形式を verdict に変換 |
| 判定 JSON | `decision` / `reason` / `confidence` / `risk` / `categories`（API 応答から内部形式へ変換） |

`model` には `DECISION_MODEL` の値がそのまま入ります。どちらのエンドポイントを既定で使うかは
`DECISION_API_TYPE` で選びます（`systemone` → `/systemone`、`decisions` → `/decisions`）。`/systemone` では System One の `state` / `questions` 形式、
`/decisions` では LiteLLM Decisions API の `input` / `questions` 形式をそれぞれ送信します。
旧値の `system-one` / `decision` も受け付けますが、それぞれ `systemone` / `decisions` に正規化されます。

`/decisions` では LiteLLM Decisions API が定義する `input` / `questions` 形式を使用し、chat completion 用の
`response_format` は送信しません。返された名前付き `answers` を内部の判定形式へ変換します。チャット互換の
API 応答の場合は、コードフェンスや前置きを含んでいても最初の JSON オブジェクトを抽出します。

## 環境変数

`.env` に置くのは次の 4 つだけです。それ以外は `.mcp.json` に直書きします。

| 変数                  | 設定場所   | 既定           | 用途                                    |
| ------------------- | ------ | ------------ | ------------------------------------- |
| `DECISION_BASE_URL` | `.env` | （必須）         | 判定 API のベース URL。末尾の `/` は除去されます       |
| `DECISION_API_KEY`  | `.env` | （必須）         | Bearer トークン                           |
| `DECISION_MODEL`    | `.env` | （必須）         | リクエストの `model` フィールドに送るモデル名。System One は `typesafe-ai/jev` |
| `DECISION_API_TYPE` | `.env` | `systemone` | 既定で使うエンドポイント（`systemone` / `decisions`） |

以下は `.mcp.json` に直書きする任意設定です。

| 変数                             | 既定                 | 用途                                         |
| ------------------------------ | ------------------ | ------------------------------------------ |
| `DECISION_ESCALATION`          | `off`              | 低確信時に `/decisions` へ二次判定                     |
| `DECISION_ESCALATE_CONFIDENCE` | `0.6`              | エスカレーション閾値                                 |
| `DECISION_TIMEOUT_SECONDS`     | `10`               | 1 リクエストのタイムアウト                             |
| `DECISION_MAX_RETRIES`         | `2`                | リトライ回数（指数バックオフ）                            |
| `DECISION_CACHE_TTL_SECONDS`   | `0`                | 同一ツール + 引数のキャッシュ TTL。`0` で無効               |
| `DECISION_FAILURE_MODE`        | `ask_user`         | 判定 API 失敗時の挙動（`ask_user` / `deny` / `allow`） |
| `GUARD_MODE`                   | `write_only`       | `write_only`（対象ツールのみ）/ `all`（全ツール）          |
| `GUARDED_TOOLS`                | `terminal,edit,create,delete,web_fetch` | `write_only` で判定するツール（カンマ区切りの正規名） |
| `SKIPPED_TOOLS`                | `read,search,list,ask_user,todo,task,web_search,other` | `write_only` で判定しないツール（カンマ区切りの正規名） |
| `GUARD_AUDIT_LOG`              | `logs/audit.jsonl` | 監査ログの出力先                                   |

`GUARDED_TOOLS` / `SKIPPED_TOOLS` はカンマ区切りで、`terminal` / `edit` / `create` / `delete` / `web_fetch` /
`web_search` / `read` / `search` / `list` / `ask_user` / `todo` / `task` / `mcp` / `other` の正規名を受け付けます。
`run_in_terminal` や `apply_patch` などの別名も正規名に変換されます。未知の名前は起動時エラーになります。
両方に同じツールを書いた場合も起動時エラーです。
どちらのリストにも無いツールは、従来どおり書き込み系なら判定、読み取り系ならスキップされます。
`GUARD_MODE=all` のときは両リストとも無視され、すべてのツールが判定されます。

## preToolUse フック（任意）

MCP ツールはエージェントの善意に依存します。強制力を持たせたい場合は、同じ判定ロジックを使う
`preToolUse` フックを有効化します。**既定では無効**です。

1. `npm run build` で `dist/hook.cjs` を生成します。
2. `.github/hooks/decisions-guard.json.example` を `.github/hooks/decisions-guard.json` にリネームします。
3. フックは起動時にカレントディレクトリの `.env` を読み込みます（実環境変数が優先）。リポジトリルートに `.env` を置いてください。
4. 信頼済みワークスペースで新しいセッションを開始し、`run_in_terminal` などが判定されることを確認します。

```json
{
  "version": 1,
  "hooks": {
    "preToolUse": [
      {
        "type": "command",
        "command": "node ./dist/hook.cjs",
        "timeoutSec": 20
      }
    ]
  }
}
```

フックは stdin のイベント（camelCase の `toolName` / `toolArgs`、または VS Code 互換の
`tool_name` / `tool_input`）を読み、stdout に 1 つの JSON だけを出力します。

```json
{
  "permissionDecision": "ask",
  "permissionDecisionReason": "[ASK_USER] Force-pushing rewrites shared history. (risk: high, confidence: 0.82, source: model)"
}
```

`ALLOW` → `allow`、`ASK_USER` → `ask`、`DENY` → `deny` にマップされます。
入力の解析失敗、設定不足、想定外の例外時は `ask` を返します（fail-safe）。

> **注意**: コマンドフックはエラー時に fail-closed（拒否）、タイムアウト時は fail-open（通常の権限フローへ）です。
> また **Allow all** でもフックの `deny` が実際にブロックするかは環境依存です。有効化後は必ず実機で確認してください。

## 仕組み

```mermaid
flowchart LR
  A[VS Code Copilot<br/>Allow all] -->|MCP tool call| B[decisions-guard<br/>stdio MCP server]
  A -.->|optional preToolUse hook| C[dist/hook.cjs]
  B --> D[Guard]
  C --> D
  D -->|POST /systemone| E[Decisions API]
  D -->|POST /decisions<br/>低確信時のみ| E
  D --> F[logs/audit.jsonl]
```

`Guard` はツール名を正規化し（`run_in_terminal` / `Bash` → `terminal`、`apply_patch` / `Edit` → `edit` など）、
`write_only` モードでは読み取り系を即 `ALLOW` します。それ以外は判定モデルに問い合わせ、
必要なら Decision モデルへエスカレーションします。

## 開発

```bash
npm run typecheck   # tsc --noEmit
npm test            # vitest
npm run build       # dist/index.cjs, dist/hook.cjs
```

## トラブルシュート

| 症状                          | 対処                                                              |
| --------------------------- | --------------------------------------------------------------- |
| 起動時に `DECISION_BASE_URL ... is required` | 環境変数が MCP クライアントに渡っていません。`.mcp.json` の `env` を確認してください         |
| 常に `source: "fallback"` になる   | `health_check` を実行し、`DECISION_BASE_URL` と `/models` の到達性を確認してください           |
| 判定が `ASK_USER` ばかりになる        | `DECISION_ESCALATION=on` と `DECISION_ESCALATE_CONFIDENCE` を調整してください |
| 読み取り系まで判定されて遅い              | `GUARD_MODE=write_only`（既定）になっているか確認してください                      |
| フックが動かない                    | `.github/hooks/decisions-guard.json` にリネームしたか、`dist/hook.cjs` をビルドしたか確認してください |

## 制約

- MCP ツールのみの運用では、エージェントが `evaluate_tool_call` を呼ばない限り判定されません。
- フックの `deny` が **Allow all** を上書きできるかは VS Code のバージョンとハーネスに依存します。
- 判定モデルの精度はゲートウェイ側のモデルに依存します。誤判定に備えて監査ログを確認してください。
- 認証付きのリモート配備（TLS 終端など）はスコープ外です。

## ライセンス

MIT
