# WoW Forever 插件工厂

[English](README.md) | [Русский](README.ru.md) | **简体中文** | [Español](README.es.md) | [Deutsch](README.de.md) | [Français](README.fr.md) | [Português (BR)](README.pt-BR.md) | [日本語](README.ja.md)

面向 **World of Warcraft: Forever**（客户端 `1.60.1`，TOC `## Interface: 16001`，Lua 5.1，mainline API）的“研究优先”插件工厂，覆盖完整生命周期：

```
intake -> research -> analysis -> develop -> test -> version -> deploy -> verify -> document
```

本仓库提供工具链、模板、质量门禁和面向 AI 代理的指令。它生成的每个插件都应放在**独立**的 GitHub 仓库中，并发布到 CurseForge（Forever），可选发布到 Wago。

核心原则：**先证明插件还不存在。** 如果已有类似插件能在 Forever 上运行，采用、扩展或 fork 它通常比重新实现更划算。决策与理由记录在 `analysis.json` 中，而不是聊天记录里。

**一旦发现类似的 Forever 插件，流水线会强制停止**（`blocked`，不是 failed）：在你采用/扩展/分叉它，或传入 `--build --reason "为什么必须新做"` 之前，`develop` 不会写入任何文件。

如果搜索源不可用（没有 `CURSEFORGE_API_KEY`、GitHub token 被拒绝），research 也会停止，而不是假装想法唯一；`--allow-partial` 表示显式接受不完整的检查。

> 状态：`0.1.0`，早期版本。CLI、MCP schema 和 vault 格式仍可能变化。Dry-run 已验证；live 发布需要你自己的凭据。

---

## 为什么需要它

多数插件生成器止步于“这里有一个 Lua 文件”。这里把插件当作一次小型发布：调研现有方案、判断 Forever 兼容性、对脚手架执行门禁、检查 Lua 5.1、打包合法 zip、升级版本、通过 GitHub API 发布、再次验证产物，并把每次失败写入相互链接的知识库。

| 层 | 位置 | 作用 |
|---|---|---|
| 确定性核心 | `core/` | TOC、Lua 5.1、XML、打包、semver、GitHub API、CurseForge API、调研、审计、运行状态 |
| Pipeline CLI (`waf`) | `pipeline/` | 阶段、门禁、产物、面向人和代理的命令 |
| MCP 服务器 | `mcp-server/server.mjs` | 23 个 stdio 工具：调研、开发、测试、部署、文档、模型路由 |
| 插件模板 | `templates/addon/` | TOC 16001、Lua 骨架、`.pkgmeta`、CI 与 release workflow |
| 代理 | `agents/` | 角色、职责边界、交接协议 |
| 技能 | `skills/` | 每个阶段的分步指令 |
| Obsidian vault | `vault/`（生成） | 运行、插件、发布、诊断和门禁错误的链接图 |
| 文档 | `docs/` | 平台、流水线、GitHub Actions、CurseForge、MCP、模型、ADR |

## 环境要求

- **Node.js 20+** 和 npm，这是唯一硬性要求。
- 可选：`git`（本地 changelog/tag）、Python 3.9+ 或 `uv`（`addon-auditor`）、本地 WoW Forever 客户端（冒烟检查）。
- Dry-run 不需要任何凭据。Live 发布需要环境变量，见[配置](#配置)。

## 快速开始

```bash
git clone https://github.com/<your-login>/wow-forever-addon-factory.git
cd wow-forever-addon-factory
npm install
cp .env.example .env        # 可选；只有 live 发布才需要填写
```

创建运行并驱动流水线：

```bash
# 1. 记录想法与验收标准。
node pipeline/cli.mjs init my-addon \
  --name "MyAddon" \
  --description "A small quality-of-life addon for WoW Forever." \
  --must-have "feature one" \
  --must-have "feature two"

# 会打印运行 id，例如 20261127-my-addon。
# 2. 跑完所有阶段，遇到第一个失败门禁即停止。
node pipeline/cli.mjs run 20261127-my-addon
```

`waf run` 在第一个失败门禁处停止，并打印重跑该阶段的命令。部署默认是 **dry-run**：没有 `--live` 不会创建或上传任何东西。

生成的插件位于 `addons/<AddonName>/`（本仓库已 git-ignore）。完整示例见 [`examples/ForeverHello`](examples/ForeverHello)，无需运行即可查看预期产物。

### 单独运行阶段

```bash
waf init       <slug> --name "Title" --description "..." --must-have "..."
waf research   <run-id> --query "cooldown timer" --directory-pages 6
waf analysis   <run-id> [--build --reason "..."]            # --build = 明确选择重新实现
waf develop    <run-id> --owner <gh-user>    # 脚手架；--source <dir> 迁移现有源码
waf test       <run-id> [--strict]
waf version    <run-id> --bump minor --notes "- Added ..."
waf deploy     <run-id> --owner <gh-user> --curse-id 123456 [--live]
waf verify     <run-id>
waf document   <run-id> [--vault ./vault]    # 生成 Obsidian 链接笔记
waf document   --all                         # 重建整个 vault
waf knowledge  "<symptom>" [--limit 20]      # 重新诊断前先搜索已知错误
```

这里的 `waf` 指 `node pipeline/cli.mjs`。可用 `npm link` 全局安装，或使用 `npm run waf -- <args>`。

其他命令：

```bash
waf list                    # 所有运行
waf status <run-id>         # 以 JSON 输出 run.json 摘要
waf next <run-id>           # 下一阶段与确切命令
waf doctor                  # 环境与凭据就绪情况
waf platform                # Forever 常量与规则
npm test                    # node:test（23 个测试）
npm run agents -- matrix    # 角色 -> provider/model
```

## 流水线与门禁

| 阶段 | 做什么 | 关键门禁 | 产物 |
|---|---|---|---|
| **intake** | 想法、must-have、插件名、目标 Interface | `name`, `feature_spec`, `must_have`, `interface_target` | `run.json`, `spec.json` |
| **research** | CurseForge API、GitHub Search、Forever 目录 | `sources_attempted`, `candidates_found`, `forever_classified`, `coverage_complete`, `duplicate_screened` | `research.json` |
| **analysis** | Forever 兼容性、需求覆盖、维护状态、许可证 | `decision` (adopt/extend/fork/build), `rationale`, `no_existing_addon`, `forever_supported` | `analysis.json` |
| **develop** | 从模板生成或复制现有源码 | `toc_present`, `toc_interface` = 16001, `toc_files`, `lua_lint`, `xml_valid` | `develop.json`, 插件 |
| **test** | 内置审计 + 可选外部 `addon-auditor`；打包 zip | `audit_errors`, `package_build`, `zip_toc`, `zip_interface` | `test.json`, `dist/*.zip` |
| **version** | Semver、所有 TOC 的 `## Version`、git changelog | `semver`, `toc_updated`, `changelog` | `version.json` |
| **deploy** | GitHub 仓库 + HTTPS push、tag/release、CurseForge 上传 | `github`, `curseforge`, `tag`, `live_confirmed` | `deploy.json` |
| **verify** | 复查 zip/TOC、GitHub、CurseForge | `zip_interface`, `zip_installable`, `github_reachable`, `curseforge_tracked` | `verify.json` |
| **document** | Obsidian 图：运行、插件、发布、门禁错误、阶段诊断 | `vault_ready`, `notes_written`, `diagnostics_logged`, `errors_indexed`, `links_resolve` | `document.json`, `vault/` |

运行状态在 `runs/<YYYYMMDD>-<slug>/run.json`：状态、尝试、门禁、事件。门禁是可执行检查，不是提示词里的文字；失败会停止 `waf run`。

## 模板生成内容

- TOC：`## Interface: 16001`、`## Version`、`## SavedVariables`，可选 `## X-Curse-Project-ID` / `## X-Wago-ID`。
- Lua 5.1 事件/工具骨架，不使用 `goto`、`//`、位运算符、`loadstring`、`RunScript`、`require`。
- Lua 5.1 与 XML 格式检查，包括 secure template 规则。
- `tools/validate.py`、`tools/package.py` 供本地/CI 使用。
- `.pkgmeta`、`LICENSE`、`README.md`、`CHANGELOG.md`。
- `.github/workflows/ci.yml` 与 `release.yml`（BigWigsMods/packager `v2.7.0`，`-g 1.60.1`）。
- 只有一个顶层目录且 TOC 合法的 zip。

## Forever 平台限制

由核心强制检查，详见 [docs/forever-platform.md](docs/forever-platform.md)：

- 仅 **Lua 5.1**。禁止 `goto`、`//`、位运算符、`loadstring`、`RunScript`、`require`、`io.*`、危险的 `os.*`。
- **Secret values**：战斗中部分数字不能比较或相加。检查 `issecretvalue`，UI 必须能处理 `nil`。
- **Realm ID** 可能为空；不要在没有 fallback 的情况下构造唯一键。
- **受保护操作**只能通过 secure template。
- 安装路径：`World of Warcraft/_forever_/Interface/AddOns/<Addon>`。
- 客户端 `1.60.1`，Interface `16001`，CurseForge game version type id `88568`。

## MCP 服务器

服务器是同一套阶段之上的轻量 stdio 传输层，返回 JSON，不执行任意代码。

```bash
node mcp-server/server.mjs   # stderr: "wow-addon-factory MCP server ready (24 tools)"
```

在 `$DSH_HOME/profiles/<profile>/cordis.patch.yml` 中注册（完整片段见 [docs/mcp-tools.md](docs/mcp-tools.md)）：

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

工具在新会话中显示为 `mcp__wow_addon_factory__*`。Live 操作要求 `dryRun: false`（发布工具）或同时 `live: true` **和** `confirmLive: true`（阶段工具）。完整列表：[docs/mcp-tools.md](docs/mcp-tools.md)。

## Obsidian 知识库

`waf document` 把链接图写入 `./vault`（可用 `--vault <dir>` 或 `WAF_VAULT_DIR` 覆盖）：

- **插件**是中心节点：运行、发布、诊断、未关闭错误。
- **运行**链接插件、当前发布、门禁错误表和诊断。
- **发布**链接插件、运行、上一个/下一个发布，以及该版本的错误和诊断。
- **错误**累积出现次数，并链接插件、发布和产生它的诊断。
- **诊断**描述一次阶段尝试，并以 `## Связи`（链接）开头。

生成块由 `<!-- waf:start -->` / `<!-- waf:end -->` 包围；块外的手写内容在重新生成时保留。`waf document --all` 在工厂/模板更新后重建所有运行。更多：[docs/obsidian.md](docs/obsidian.md)。

## 代理角色与模型路由

八个角色：`orchestrator`、`researcher`、`analyst`、`developer`、`tester`、`release-manager`、`deployer`、`documentarian`。职责边界和交接见 [docs/agent-roles.md](docs/agent-roles.md)。

路由在 [`config/agent-models.json`](config/agent-models.json)：长上下文编排/分析使用云端 DeepSeek，机械性角色使用本地 Ollama，并声明 fallback。检查：

```bash
npm run agents -- matrix
node core/agent-models.mjs check --ollama
```

本地路由是可选的。没有 Ollama 时，在配置中改用云端模型，或只使用 CLI 而不启动代理。

## 配置

复制 `.env.example` 为 `.env`，只填写需要的项：

| 变量 | 用途 |
|---|---|
| `GITHUB_TOKEN` | 具有创建仓库和 contents 权限的 GitHub PAT（live 发布） |
| `GITHUB_OWNER` | 发布插件的默认 GitHub 登录名/owner |
| `CURSEFORGE_API_KEY` | 只读 CurseForge Core API key（调研/验证） |
| `CF_API_TOKEN` | CurseForge 作者上传 token（live 上传，**不是** API key） |
| `CURSEFORGE_PROJECT_ID` | 默认数字 CurseForge 项目 id |
| `WAGO_API_TOKEN` / `WAGO_PROJECT_ID` | 可选的 Wago Addons 发布 |
| `WOW_FOREVER_PATH` | 可选的本地 WoW Forever 客户端路径（冒烟检查） |
| `WAF_VAULT_DIR` | 可选的默认 vault 目录 |

密钥只从进程环境读取；MCP schema 不接受 token 参数。`.env` 已 git-ignore。不要把 token 粘贴到 issue、提交或日志中。

## 安全模型

- **默认 dry-run。** 没有 `--live` / `dryRun: false`，`waf deploy` 和 MCP 发布工具不会做任何破坏性操作。
- **Live 需要明确确认。** 阶段工具要求同时 `live: true` 和 `confirmLive: true`。
- **CurseForge 首个文件必须手传。** 项目只有在仪表盘上传首个文件后才通过审核。使用 `--first-upload-manual`，然后 `--manual-upload-confirmed`。
- **每个阶段一个 owner。** Tester 不改代码，developer 不签署自己的发布，deployer 不批准自己的部署。
- **脱敏。** 错误消息经过 token 清洗。不要记录整个环境。

## 测试与 CI

```bash
npm test          # node:test，23 个测试，无需网络
npm run test:ci   # CI 使用同一套
```

覆盖 TOC 解析、Lua/XML、semver、changelog、打包、调研结果合并、vault 图（含断链检查）、代理路由和 MCP 工具注册表。测试使用临时目录；唯一夹具是 [`examples/ForeverHello`](examples/ForeverHello)。GitHub Actions 通过 [`.github/workflows/ci.yml`](.github/workflows/ci.yml) 在 Node 20 和 22 上运行。

## 仓库结构

```
wow-addon-factory/
  core/             # 确定性核心（ESM，无构建步骤）
  pipeline/         # CLI 与阶段
  mcp-server/       # stdio MCP 服务器
  templates/addon/  # 新插件模板
  examples/         # 生成的示例插件
  addons/           # 你生成的插件（git-ignored）
  runs/             # 运行状态与产物（git-ignored）
  vault/            # Obsidian 知识库（git-ignored）
  agents/           # 角色指令
  skills/           # 代理技能
  docs/             # 文档与 ADR
  test/             # node:test + MCP smoke 输入
```

## 文档

- [架构](docs/architecture.md)
- [流水线与门禁](docs/pipeline.md)
- [WoW Forever 平台](docs/forever-platform.md)
- [MCP 工具](docs/mcp-tools.md)
- [GitHub Actions](docs/github-actions.md)
- [CurseForge](docs/curseforge.md)
- [代理与交接](docs/agent-roles.md)
- [Obsidian vault](docs/obsidian.md)
- [模型路由](docs/model-routing.md)
- [ADR](docs/adr/)

## 已知限制

- `addon-auditor` 是可选的。没有它时使用内置 fallback 审计，并在 `test.json` 中记录。
- Live GitHub/CurseForge 发布需要你自己的 token 和真实 project id；全新克隆中验证的是 dry-run。
- CurseForge 没有 API key 时返回 0 个候选，并把来源标记为 `blocked`，而不是静默空列表。
- 部分环境禁止子进程。GitHub 发布因此使用 HTTPS Git Data API；本地 `git` 只用于 changelog/tag，并可安全降级。

## 贡献

欢迎 issue 和 pull request。请先阅读 [CONTRIBUTING.md](CONTRIBUTING.md) 和 [SECURITY.md](SECURITY.md)。不要提交生成的插件、运行状态、vault 内容或凭据。

## 许可证

MIT，见 [LICENSE](LICENSE)。模板和技能可用于你自己的插件；fork 他人插件时请保留署名。
