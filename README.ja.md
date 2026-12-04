# WoW Forever アドオンファクトリー

[English](README.md) | [Русский](README.ru.md) | [简体中文](README.zh-CN.md) | [Español](README.es.md) | [Deutsch](README.de.md) | [Français](README.fr.md) | [Português (BR)](README.pt-BR.md) | **日本語**

**World of Warcraft: Forever**（クライアント `1.60.1`、TOC `## Interface: 16001`、Lua 5.1、mainline API）向けの「リサーチ優先」アドオンファクトリーです。ライフサイクル全体を扱います：

```
intake -> research -> analysis -> develop -> test -> version -> deploy -> verify -> document
```

このファクトリーはツール群、テンプレート、品質ゲート、エージェント向け指示です。生成された各アドオンは**独立した** GitHub リポジトリで管理し、CurseForge（Forever）へ公開します（任意で Wago も）。

基本原則：**アドオンがまだ存在しないことを先に証明する。** 似たアドオンが Forever で動いているなら、採用・拡張・フォークのほうが新規実装より安く済みます。判断と根拠はチャットではなく `analysis.json` に残します。

**類似の Forever アドオンが見つかるとパイプラインは強制停止します**（failed ではなく `blocked`）。採用・拡張・フォークするか、`--build --reason "なぜ新規なのか"` を渡すまで `develop` は何も書き込みません。

検索ソースが利用できない場合（`CURSEFORGE_API_KEY` なし、GitHub トークン拒否）も research は停止し、独自性を装いません。`--allow-partial` で不完全なチェックを明示的に受け入れます。

> ステータス：`0.1.0`、初期版。CLI、MCP スキーマ、vault 形式は変更される可能性があります。dry-run は検証済み、live 公開には自分の認証情報が必要です。

---

## なぜ必要か

多くのジェネレーターは「Lua ファイルをどうぞ」で終わります。ここではアドオンを小さなリリースとして扱います：先行調査、Forever 互換性の分類、スキャフォールドのゲート、Lua 5.1 lint、有効な zip、バージョニング、GitHub API 経由の公開、成果物の再検証、そして失敗を相互リンクした知識ベース。

| レイヤー | 場所 | 役割 |
|---|---|---|
| 決定的コア | `core/` | TOC、Lua 5.1、XML、パッケージング、semver、GitHub API、CurseForge API、調査、監査、実行状態 |
| Pipeline CLI (`waf`) | `pipeline/` | ステージ、ゲート、成果物、人とエージェント向けコマンド |
| MCP サーバー | `mcp-server/server.mjs` | 23 個の stdio ツール：調査、開発、テスト、デプロイ、ドキュメント、モデルルーティング |
| アドオンテンプレート | `templates/addon/` | TOC 16001、Lua 雛形、`.pkgmeta`、CI と release workflow |
| エージェント | `agents/` | 役割、責任範囲、引き継ぎ |
| スキル | `skills/` | ステージごとの手順 |
| Obsidian vault | `vault/`（生成） | 実行・アドオン・リリース・診断・ゲートエラーのリンクグラフ |
| ドキュメント | `docs/` | プラットフォーム、パイプライン、GitHub Actions、CurseForge、MCP、モデル、ADR |

## 必要条件

- **Node.js 20+** と npm。これだけが必須です。
- 任意：ローカル changelog/tag 用の `git`、`addon-auditor` 用の Python 3.9+ または `uv`、スモークテスト用のローカル WoW Forever。
- dry-run に認証情報は不要です。live 公開は環境変数を使います。[設定](#設定)を参照。

## クイックスタート

```bash
git clone https://github.com/<your-login>/wow-forever-addon-factory.git
cd wow-forever-addon-factory
npm install
cp .env.example .env        # 任意；live のみ
```

実行を作成し、パイプラインに任せます：

```bash
# 1. アイデアと受け入れ条件を記録。
node pipeline/cli.mjs init my-addon \
  --name "MyAddon" \
  --description "A small quality-of-life addon for WoW Forever." \
  --must-have "feature one" \
  --must-have "feature two"

# 実行 ID（例: 20261127-my-addon）が表示されます。
# 2. 全ステージを実行。最初の失敗ゲートで停止。
node pipeline/cli.mjs run 20261127-my-addon
```

`waf run` は最初の失敗ゲートで停止し、そのステージを再実行するコマンドを表示します。デプロイは既定で **dry-run**：`--live` なしでは何も作成・アップロードしません。

生成アドオンは `addons/<AddonName>/` に置かれます（このリポジトリでは git 管理外）。完全な例は [`examples/ForeverHello`](examples/ForeverHello) にあります。

### 個別ステージ

```bash
waf init       <slug> --name "Title" --description "..." --must-have "..."
waf research   <run-id> --query "cooldown timer" --directory-pages 6
waf analysis   <run-id> [--build --reason "..."]            # --build = 新規実装を選択
waf develop    <run-id> --owner <gh-user>    # 雛形；--source <dir> で移植
waf test       <run-id> [--strict]
waf version    <run-id> --bump minor --notes "- Added ..."
waf deploy     <run-id> --owner <gh-user> --curse-id 123456 [--live]
waf verify     <run-id>
waf document   <run-id> [--vault ./vault]    # Obsidian のリンクノート
waf document   --all                         # vault 全体を再構築
waf knowledge  "<symptom>" [--limit 20]      # 再診断前に既知エラーを検索
```

ここで `waf` は `node pipeline/cli.mjs` です。`npm link` でグローバル化するか、`npm run waf -- <args>` を使います。

その他：

```bash
waf list                    # 全実行
waf status <run-id>         # run.json の概要を JSON で
waf next <run-id>           # 次のステージと正確なコマンド
waf doctor                  # 環境と認証情報
waf platform                # Forever の定数とルール
npm test                    # node:test（23 テスト）
npm run agents -- matrix    # 役割 -> provider/model
```

## パイプラインとゲート

| ステージ | 内容 | 主なゲート | 成果物 |
|---|---|---|---|
| **intake** | アイデア、must-have、名前、対象 Interface | `name`, `feature_spec`, `must_have`, `interface_target` | `run.json`, `spec.json` |
| **research** | CurseForge API、GitHub Search、Forever カタログ | `sources_attempted`, `candidates_found`, `forever_classified`, `coverage_complete`, `duplicate_screened` | `research.json` |
| **analysis** | Forever 互換性、要件カバレッジ、保守状況、ライセンス | `decision` (adopt/extend/fork/build), `rationale`, `no_existing_addon`, `forever_supported` | `analysis.json` |
| **develop** | テンプレートから生成、または既存ソースをコピー | `toc_present`, `toc_interface` = 16001, `toc_files`, `lua_lint`, `xml_valid` | `develop.json`, アドオン |
| **test** | 内部監査 + 利用可能なら外部 `addon-auditor`；zip 作成 | `audit_errors`, `package_build`, `zip_toc`, `zip_interface` | `test.json`, `dist/*.zip` |
| **version** | Semver、全 TOC の `## Version`、git から changelog | `semver`, `toc_updated`, `changelog` | `version.json` |
| **deploy** | GitHub リポジトリ + HTTPS API push、tag/release、CurseForge | `github`, `curseforge`, `tag`, `live_confirmed` | `deploy.json` |
| **verify** | zip/TOC、GitHub、CurseForge を再確認 | `zip_interface`, `zip_installable`, `github_reachable`, `curseforge_tracked` | `verify.json` |
| **document** | Obsidian グラフ：実行、アドオン、リリース、エラー、診断 | `vault_ready`, `notes_written`, `diagnostics_logged`, `errors_indexed`, `links_resolve` | `document.json`, `vault/` |

実行状態は `runs/<YYYYMMDD>-<slug>/run.json`：ステータス、試行、ゲート、イベント。ゲートは実行可能な検査であり、プロンプト内の文章ではありません。失敗すると `waf run` が停止します。

## テンプレートが生成するもの

- TOC：`## Interface: 16001`、`## Version`、`## SavedVariables`、任意で `## X-Curse-Project-ID` / `## X-Wago-ID`。
- Lua 5.1 のイベント/ユーティリティ雛形。`goto`、`//`、ビット演算子、`loadstring`、`RunScript`、`require` は不使用。
- Lua 5.1 lint と XML 検証（secure template ルールを含む）。
- ローカル/CI 用 `tools/validate.py`、`tools/package.py`。
- `.pkgmeta`、`LICENSE`、`README.md`、`CHANGELOG.md`。
- `.github/workflows/ci.yml` と `release.yml`（BigWigsMods/packager `v2.7.0`、`-g 1.60.1`）。
- 最上位フォルダが 1 つだけの有効な Forever TOC zip。

## Forever プラットフォーム制約

コアが強制します。詳細は [docs/forever-platform.md](docs/forever-platform.md)：

- **Lua 5.1** のみ。`goto`、`//`、ビット演算子、`loadstring`、`RunScript`、`require`、`io.*`、危険な `os.*` は禁止。
- **Secret values**：戦闘中は比較・加算できない数値があります。`issecretvalue` を確認し、UI は `nil` に耐えること。
- **Realm ID** は空の可能性あり。フォールバックなしで一意キーを作らない。
- **保護された操作**は secure template 経由のみ。
- インストール先：`World of Warcraft/_forever_/Interface/AddOns/<Addon>`。
- クライアント `1.60.1`、Interface `16001`、CurseForge game version type id `88568`。

## MCP サーバー

CLI と同じステージ上に載る薄い stdio トランスポートです。JSON を返し、任意コードは実行しません。

```bash
node mcp-server/server.mjs   # stderr: "wow-addon-factory MCP server ready (24 tools)"
```

`$DSH_HOME/profiles/<profile>/cordis.patch.yml` に登録します（完全な例は [docs/mcp-tools.md](docs/mcp-tools.md)）：

```yaml
- insert:
    - id: mcp-wow-addon-factory
      name: "@deepseek-ai/dsh-mcp-client"
      config:
        transport: stdio
        serverName: wow_addon_factory
        command: node
        args: ["mcp-server/server.mjs"]
        cwd: /path/to/wow-addon-factory
        env:
          GITHUB_OWNER: your-github-login
        toolCallTimeoutMs: 180000
        failOnStartupError: false
```

ツールは新しいセッションで `mcp__wow_addon_factory__*` として表示されます。live 操作には `dryRun: false`（公開ツール）または `live: true` **かつ** `confirmLive: true`（ステージ）が必要です。一覧：[docs/mcp-tools.md](docs/mcp-tools.md)。

## Obsidian vault

`waf document` は `./vault` にリンクグラフを書き込みます（`--vault <dir>` または `WAF_VAULT_DIR` で変更可）：

- **アドオン**はハブ：実行、リリース、診断、未解決エラー。
- **実行**はアドオン、現在のリリース、ゲートエラー表、診断にリンク。
- **リリース**はアドオン、実行、前後のリリース、そのバージョンのエラーと診断にリンク。
- **エラー**は発生回数を蓄積し、アドオン、リリース、診断にリンク。
- **診断**はステージ試行を記述し、`## Связи`（リンク）で始まる。

生成ブロックは `<!-- waf:start -->` / `<!-- waf:end -->` で囲まれ、外側の手書き内容は再生成後も残ります。`waf document --all` はファクトリー/テンプレート更新後に全実行を再構築します。詳細：[docs/obsidian.md](docs/obsidian.md)。

## エージェント役割とモデルルーティング

8 役割：`orchestrator`、`researcher`、`analyst`、`developer`、`tester`、`release-manager`、`deployer`、`documentarian`。責任範囲と引き継ぎは [docs/agent-roles.md](docs/agent-roles.md)。

ルーティングは [`config/agent-models.json`](config/agent-models.json)：長文脈の編成/分析はクラウド DeepSeek、機械的役割はローカル Ollama、フォールバック付き。確認：

```bash
npm run agents -- matrix
node core/agent-models.mjs check --ollama
```

ローカルルートは任意です。Ollama がない場合は設定をクラウドモデルにするか、エージェントを起動せず CLI を使います。

## 設定

`.env.example` を `.env` にコピーし、必要な項目だけ埋めます：

| 変数 | 用途 |
|---|---|
| `GITHUB_TOKEN` | リポジトリ作成と contents 権限を持つ GitHub PAT（live 公開） |
| `GITHUB_OWNER` | 公開アドオンの既定 GitHub ログイン/owner |
| `CURSEFORGE_API_KEY` | CurseForge Core API の読み取り専用キー（調査/検証） |
| `CF_API_TOKEN` | CurseForge 作者アップロードトークン（API キーでは**ない**） |
| `CURSEFORGE_PROJECT_ID` | 既定の数値プロジェクト ID |
| `WAGO_API_TOKEN` / `WAGO_PROJECT_ID` | 任意の Wago Addons 公開 |
| `WOW_FOREVER_PATH` | 任意のローカル WoW Forever（スモークテスト） |
| `WAF_VAULT_DIR` | 任意の既定 vault ディレクトリ |

シークレットはプロセス環境からのみ読み取ります。MCP スキーマはトークンを引数に取りません。`.env` は git 管理外です。トークンを issue、コミット、ログに貼らないでください。

## セキュリティモデル

- **既定は dry-run。** `waf deploy` と MCP 公開ツールは `--live` / `dryRun: false` なしでは破壊的操作をしません。
- **live は明示確認が必要。** ステージツールは `live: true` と `confirmLive: true` の両方を要求します。
- **CurseForge の最初のファイルは手動。** ダッシュボードで最初のファイルを上げるまでモデレーションを通りません。`--first-upload-manual` の後 `--manual-upload-confirmed`。
- **ステージごとに 1 owner。** Tester はコードを直さず、developer は自分のリリースを承認せず、deployer は自分のデプロイを承認しません。
- **秘匿化。** エラーメッセージはトークン除去を通ります。環境全体をログに残さないでください。

## テストと CI

```bash
npm test          # node:test、23 テスト、ネットワーク不要
npm run test:ci   # CI 用の同じスイート
```

TOC 解析、Lua/XML、semver、changelog、パッケージング、調査結果のマージ、vault グラフ（リンク切れ含む）、エージェントルーティング、MCP ツール登録をカバー。テストは一時ディレクトリを使い、唯一のフィクスチャは [`examples/ForeverHello`](examples/ForeverHello)。GitHub Actions は [`.github/workflows/ci.yml`](.github/workflows/ci.yml) で Node 20 と 22 を実行します。

## リポジトリ構成

```
wow-addon-factory/
  core/             # 決定的コア（ESM、ビルド不要）
  pipeline/         # CLI とステージ
  mcp-server/       # stdio MCP サーバー
  templates/addon/  # アドオンテンプレート
  examples/         # 生成済みサンプルアドオン
  addons/           # 生成したアドオン（git 管理外）
  runs/             # 実行状態と成果物（git 管理外）
  vault/            # Obsidian 知識ベース（git 管理外）
  agents/           # 役割指示
  skills/           # エージェントスキル
  docs/             # ドキュメントと ADR
  test/             # node:test + MCP スモーク入力
```

## ドキュメント

- [アーキテクチャ](docs/architecture.md)
- [パイプラインとゲート](docs/pipeline.md)
- [WoW Forever プラットフォーム](docs/forever-platform.md)
- [MCP ツール](docs/mcp-tools.md)
- [GitHub Actions](docs/github-actions.md)
- [CurseForge](docs/curseforge.md)
- [エージェントと引き継ぎ](docs/agent-roles.md)
- [Obsidian vault](docs/obsidian.md)
- [モデルルーティング](docs/model-routing.md)
- [ADR](docs/adr/)

## 既知の制限

- `addon-auditor` は任意です。ない場合はフォールバック監査を使い、`test.json` に記録します。
- GitHub/CurseForge の live 公開には自分のトークンと実際の project id が必要です。新しいクローンでは dry-run が検証済みの経路です。
- CurseForge に API キーがないと候補 0 件となり、ソースを `blocked` として記録します（無言の空リストにはしません）。
- 一部の環境では子プロセスが禁止されています。そのため GitHub 公開は HTTPS Git Data API を使います。ローカル `git` は changelog/tag のみに必要で、安全に縮退します。

## コントリビュート

issue と pull request を歓迎します。先に [CONTRIBUTING.md](CONTRIBUTING.md) と [SECURITY.md](SECURITY.md) を読んでください。生成アドオン、実行状態、vault 内容、認証情報をコミットしないでください。

## ライセンス

MIT。[LICENSE](LICENSE) を参照。テンプレートとスキルは自分のアドオンに使えます。他者のアドオンをフォークする際は帰属表示を保持してください。
