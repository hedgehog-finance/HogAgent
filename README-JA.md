# HogAgent

[English](README.md) · [简体中文](README-CN.md) · [日本語](README-JA.md)

HogAgent は汎用 AI エージェントです。質問への回答、文書の作成・編集、データ分析、プレゼンテーションの作成、作業の自動化に使えます。ターミナルやブラウザーで利用でき、JSONL RPC を通じてアプリケーションに組み込むこともできます。

- **公式サイト：**[ciweiai.com/hogagent.html](https://ciweiai.com/hogagent.html)
- **バージョン：**`1.2.8` · **ライセンス：**[GPL-3.0](LICENSE)

## 主な機能

- **タスク実行：**Quick は既存の知識と会話内の情報で回答し、Skill・ツール探索やレポートの付記を行いません。外部確認や操作には Standard への切り替えを案内します。Standard は利用可能なツールを使用し、Long Task は計画、チェックポイント、監査、再開にも対応します。[モードの境界](docs/configuration.md#conversation-mode-boundaries)を参照してください。
- **ツールと Skills：**ファイル操作、シェルコマンド、数値計算、Web 検索、ページ取得に対応します。[5 つの組み込みスキル](docs/skills.md#bundled-skills)で、スキル作成、グラフ作成、プレゼンテーション作成、文書変換、表計算ファイルの変換ができます。
- **拡張：**5 つの組み込みモジュール。サブエージェントとファイル配信は既定で有効、成果物管理はツールを追加しない常時有効の内部プロトコルです。圧縮は明示的な有効化、外部 MCP は個別設定が必要です。旧 memory 拡張は削除しました。[現在の能力一覧](docs/capability-inventory.md)を参照してください。
- **モデル：**複数のプロバイダーと独自の OpenAI 互換エンドポイントに対応し、メインモデルと監査モデルを個別に設定できます。
- **応答チャネル：**共通指示で内部の下書きを本文から分離し、ネイティブ推論ストリームを別に送信します。[チャネル制御と診断の制限](docs/configuration.md#thinking-level)を参照してください。
- **Web UI：**ストリーミング対話、履歴、ユーザーとワークスペースの選択、モデル設定、Skills、ツール、テーマ、ファイルプレビュー。
- **アプリケーション統合：**stdin/stdout の JSONL コマンドとイベント、セッション永続化、自動コンテキスト圧縮、プロセス・セッション・実行単位のコンテキスト。Gateway は認証済みプロジェクトの関連付けとメタデータを管理します。
- **実行中の修正：**RPC の `supports_steering`、セッション・実行 ID の検証、リクエストに対応する応答により、進行中のタスクへ修正を送信できます。モデルが失敗した場合も、実行終了時に未処理の修正・フォローアップを破棄し、次のタスクへの混入を防ぎます。[RPC steer](docs/orchestrator-integration.md#steer) を参照してください。

Pi Agent Harness は `src/vendor/` に含まれます。HogAgent は単独で、または HedgehogGateway、IDE プラグインなどの子プロセスとして動作します。

## インストールと実行

macOS、Linux、Windows と **Node.js >= 22.19.0** が必要です。シェル経由の Python 処理には、使用可能な Python インタープリターと `venv` が必要です。

```bash
git clone https://github.com/hedgehog-finance/HogAgent.git
cd HogAgent
npm install
npm run build

# ブラウザー UI：http://localhost:9108
node dist/bin/hogagent-web.js --port 9108 --workspace /absolute/path/to/workspace

# ターミナル対話
node dist/bin/hogagent.js --mode interactive --user default --workspace /absolute/path/to/workspace

# アプリケーション統合
node dist/bin/hogagent.js --mode rpc --user default --session example --workspace /absolute/path/to/workspace
```

起動コマンドはリポジトリのルートで個別に実行してください。`/absolute/path/to/workspace` は実際の絶対パスに置き換え、空白を含む場合は引用符で囲みます。メッセージ送信前に有効な API キーを設定してください。Web UI の起動だけならキーは不要です。Web UI は Ctrl+C、ターミナル対話は `/exit` で終了します。既存のモノレポでは `hogagent/` に移動し、クローンを省略します。

Web UI または `~/.hogagent/llm-settings.json` でモデルを設定します。

```json
{
  "provider": "hedgehog",
  "apiKey": "your-api-key",
  "baseUrl": "https://api.ciweiai.com/api/llm/v1",
  "modelId": "qwen3.8-flash"
}
```

モデル名はプロバイダーが提供するものを指定してください。検索設定は `~/.hogagent/search_settings.json`、スキルの認証情報は `~/.hogagent/skills_config.json` 内の各 Skill の `api-key` に保存します。単独実行と Gateway 管理下の実行は、この設定ディレクトリを共有します。

## ワークスペースと実行環境

`--workspace` でユーザーのワークスペースを指定します。対応関係は `~/.hogagent/user_settings.json`、会話履歴は `~/.hogagent/sessions/<ユーザーディレクトリ>/` に保存されます。指示は `AGENTS.md`、`.hogagent/hogagent.md` の順に読み込み、ワークスペースの Skills は `.hogagent/skills/` に配置します。

Gateway 管理下の Quick 会話とステートレス呼び出しでは、管理対象のセクションが確認済みのテンプレートと一致する場合に限り、[呼び出しの範囲](docs/configuration.md#conversation-mode-boundaries)に応じて指示を選択します。旧版や変更済みのセクション、ユーザーの追記、スタンドアロンの指示は全文を保持します。Gateway 管理下の Work の内部計画では、ワークスペースの指示をすべて保持し、その実行に限り workflow_def の JSON だけを返します。

スタンドアロンの CLI と Web UI は、初回の `default` ユーザーにワークスペースを指定しない場合、`~/.hogagent/workspace/`（または `<HOGAGENT_USER_DIR>/workspace/`）に `AGENTS.md` を自動作成します。既存の対応関係は維持します。テンプレートは HogAgent 自身がバージョン管理し、ビルド時も実行時も Gateway に依存しません。アップグレード後の起動・ワークスペース選択時に古いテンプレート部分だけを更新します。独自ルールは末尾の `User Rules` に追加してください。独自ルールとマーカーのない既存ファイルは保持されます。詳細は[ワークスペースのルールと更新](docs/configuration.md#workspace-instructions-and-upgrades)を参照してください。

シェルの隔離は `~/.hogagent/hogagent.json` の `sandboxMode` で設定します。macOS/Linux では `enabled` が OS サンドボックスを必須とし、`fallback` は初期化失敗時の隔離なし実行を許可します。既定の `disabled` は OS 隔離を行いません。Windows のシェルも隔離なしで動作します。詳しくは[ツールの権限](docs/tools.md)を参照してください。

## 開発と評価

```bash
npm run check
npm test -- --run
npm run build
npm run test:readme
```

`npm run test:readme` は API キーなしでビルド済みの起動方法と RPC サンプルを検証します。環境、実際のモデルでの確認範囲と制限は[リリース検証記録](docs/release-validation.md)を参照してください。

[RPC サンプル](examples/README.md)で統合方法を確認できます。

## ドキュメント

| ガイド | 内容 |
|---|---|
| [現在の能力一覧](docs/capability-inventory.md) | 5 Skills、5 拡張、ツールと公開条件 |
| [アーキテクチャ](docs/architecture.md) | ランタイム、タスク実行、コンポーネント境界 |
| [デプロイ](docs/deployment.md) | インストールと運用 |
| [設定](docs/configuration.md) | モデル、検索、共有設定、ワークスペース |
| [RPC プロトコル](docs/orchestrator-integration.md) | コマンド、イベント、実行コンテキスト |
| [ツール](docs/tools.md) / [Skills](docs/skills.md) | ツール引数とスキル開発 |
| [拡張](docs/extensions.md) / [外部 MCP](docs/external-mcp.md) | 拡張 API と外部サービス |
| [成果物](docs/artifact-manifest.md) | ファイル分類と配信 |
| [Web UI](docs/web-ui.md) | 対話、設定、ファイルプレビュー |
| [開発](docs/development.md) / [トラブルシューティング](docs/troubleshooting.md) | ビルド、テスト、診断 |

## 実装上の注意点

2026-11-04: 支払い・復旧・設定用の専用ツールを 7 個削除し、会話による承認とランタイム側の設定・復旧処理に移行しました。`[ASK_USER]` による明示的な質問では元のタスクを一時停止します。MCP ツールと公開方式は変更していません。[自動操作](docs/computer-automation.md)を参照してください。

WebUI 入力欄の Hedgehog モデル選択肢はカタログの `name` を表示し、未設定の場合は `id` を使用します。選択と推論には引き続き ID を使用します。[設定](docs/configuration.md)を参照してください。

単独ビルドは同梱の契約を検証し、frontend を必要としません。Gateway の部分テストでは `--skills=off` により開発モードだけで Skills を無効化できます。本番の共有認証情報と既定動作は変更しません。[開発](docs/development.md)と[設定](docs/configuration.md)を参照してください。

Gateway管理のHedgehog認証情報は、環境切り替え時にキーと接続先を同時に更新します。モデル設定、無効な監査設定、他のProvider設定は保持されます。[設定ガイド](docs/configuration.md)を参照してください。

Windows のチェックアウトは LF 改行を維持します。Python 環境は検証済みのフレームワーク実行ファイルのシンボリックリンクに対応し、ダウンロード中にファイルが増えても宣言済みの長さを超えて送信しません。

画像／動画入力と通常のファイル添付は別の操作です。Windows の Ctrl+V と macOS の Cmd+V に対応します。[入力仕様と検証範囲](docs/multimodal-input.md)。

Standard と Long Task ではホストの許可と利用可能な機能に応じてデスクトップやブラウザーを操作します。Quick では画面の確認やスクリーンショットを含むすべてのツールが無効です。初回の同意、会話による支払い承認、復旧の制約は[利用ガイド](docs/computer-automation.md)を参照してください。各 OS の権限と実際の支払い操作は実機確認が必要です。

対象を操作できる場合は、コンピューターの使用許可を改めて求めず、依頼の範囲内で実行します。ユーザーの操作が必要な場合は、会話での返信や設定カードを優先します。実行端末での操作が必要な場合に限り、Gateway が動作するコンピューター（単体実行では HogAgent の実行端末）で操作し、元の会話に戻って返信します。Agent は対象の状態を確認してから再開します。

Cua 0.38.0 の任意リソーステンプレート一覧が未実装の場合、構造化された「メソッドなし」応答のみ空一覧として扱います。管理対象の自動操作では、廃止された `screenshot` など一覧にないツールを送信前に拒否します。既存の復旧ロックは自動解除せず、従来の復旧手順で確認します。[MCP 診断](docs/computer-automation.md#mcp-已连接但能力发现失败)を参照してください。

自動操作の監査で、未送信処理のロック解放、不透明な保留入力の再開拒否、破損した復旧レコードの障害分離を修正しました。[回帰テスト結果](docs/release-validation.md)。

追加監査では、デスクトップ制御権の取得後に未確定の結果を再確認し、ネイティブ接続の再確立やセッション変更後に古い操作と Cua 要素参照を再利用しないよう修正しました。

### Agent long-term memory

Native memory extension / 59101 settings are retired. Gateway synchronizes the optional `hog-gateway-tools` Skill into the workspace for memory and knowledge access via General MCP. Content is distilled knowledge, at most 1800 cl100k_base tokens. Gateway captures successful business Work and explicitly enabled Chat; ordinary Chat does not authorize persistent writes. See [memory contract](docs/orchestrator-integration.md#full-history-for-agent-memory) and [Skill routing](docs/skills.md#unified-long-term-memory-skill).

HogAgent WebUI と Gateway Agent 設定から旧 memory スイッチと URL 入力を削除しました。旧フィールドを送信したクライアントには、設定を保存する前にエラーを返します。単独利用では Gateway Skill に接続先と認証 Token を設定するか、[External MCP](docs/external-mcp.md) で別の記憶サービスを利用できます。Gateway と同じデータベース構造は不要です。ビルド時に旧拡張の生成物を削除し、更新後は古いプロセスを再起動してツール一覧を更新してください。

完全履歴による記憶生成では、実行中の Harness を切り替えず、表示専用の未完了確認質問を除外します。失敗したターンは本文が空の終了マーカーとして保持し、Gateway が途中の回答を除外できるようにします。連続するユーザー入力と、再試行が成功した際の元の質問は保持され、通常の履歴表示は変わりません。[Web UI history](docs/web-ui.md) を参照してください。

Gateway の長期記憶はバックグラウンドの LlmRequest で分割・統合し、保守用 Work は作成しません。会話の更新時は保存済み記憶と新しい成功ターンだけをモデルへ送信します。読み取り専用の完全履歴 API は増分境界の検証に引き続き使用します。[統合仕様](docs/orchestrator-integration.md#full-history-for-agent-memory)を参照してください。

## 金融向けの追加スキル

金融分野で利用する場合は、必要に応じて[金融向けの拡張スキル](https://github.com/hedgehog-finance/hedgehog-skills/tree/main/hogagent)をインストールできます。企業評価（`company-valuation`）、金融計算（`fin-calc`）、テクニカル指標（`tech-indicators`）は別途提供されます。必要なスキルのディレクトリを `<workspace>/.hogagent/skills/` にコピーし、それぞれの依存パッケージをインストールしてから HogAgent を再起動してください。
