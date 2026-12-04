# Fábrica de addons WoW Forever

[English](README.md) | [Русский](README.ru.md) | [简体中文](README.zh-CN.md) | [Español](README.es.md) | [Deutsch](README.de.md) | [Français](README.fr.md) | **Português (BR)** | [日本語](README.ja.md)

Uma fábrica de addons “research-first” para **World of Warcraft: Forever** (cliente `1.60.1`, TOC `## Interface: 16001`, Lua 5.1, API mainline). Cobre todo o ciclo:

```
intake -> research -> analysis -> develop -> test -> version -> deploy -> verify -> document
```

A fábrica é o conjunto de ferramentas, o template, os gates de qualidade e as instruções para agentes. Cada addon gerado deve viver em **seu próprio** repositório GitHub e ser publicado no CurseForge (Forever) e, opcionalmente, no Wago.

Regra principal: **primeiro prove que o addon ainda não existe.** Se um addon parecido já funciona no Forever, adotar, estender ou fazer fork costuma ser mais barato do que reescrever. A decisão e a justificativa ficam em `analysis.json`, não no chat.

**O pipeline para de vez** ao encontrar um addon Forever parecido (`blocked`, não failed): `develop` não escreve nada até você adotar/estender/forkar ou passar `--build --reason "por que precisa ser novo"`.

Se uma fonte de busca estiver indisponível (sem `CURSEFORGE_API_KEY`, token do GitHub rejeitado), o research também para em vez de fingir unicidade; `--allow-partial` aceita explicitamente uma verificação incompleta.

> Status: `0.1.0`, inicial. O CLI, os schemas MCP e o formato do vault ainda podem mudar. O dry-run é testado; a publicação live exige suas próprias credenciais.

---

## Por que existe

A maioria dos geradores para em “aqui está um arquivo Lua”. Aqui um addon é um pequeno release: pesquisa de soluções existentes, classificação de compatibilidade com Forever, gates no scaffold, lint de Lua 5.1, zip válido, versionamento, publicação pela API do GitHub, reverificação do artefato e uma base de conhecimento ligada de cada falha.

| Camada | Onde | Função |
|---|---|---|
| Núcleo determinístico | `core/` | TOC, Lua 5.1, XML, empacotamento, semver, API GitHub, API CurseForge, pesquisa, auditoria, estado da execução |
| CLI do pipeline (`waf`) | `pipeline/` | Etapas, gates, artefatos, comandos para humanos e agentes |
| Servidor MCP | `mcp-server/server.mjs` | 23 ferramentas stdio: pesquisa, desenvolvimento, teste, deploy, documentação, roteamento de modelos |
| Template de addon | `templates/addon/` | TOC 16001, esqueleto Lua, `.pkgmeta`, CI e workflow de release |
| Agentes | `agents/` | Papéis, limites de responsabilidade, handoff |
| Skills | `skills/` | Instruções passo a passo por etapa |
| Vault Obsidian | `vault/` (gerado) | Grafo ligado de execuções, addons, releases, diagnósticos e erros de gates |
| Documentação | `docs/` | Plataforma, pipeline, GitHub Actions, CurseForge, MCP, modelos, ADRs |

## Requisitos

- **Node.js 20+** e npm. É o único requisito obrigatório.
- Opcional: `git` para changelogs/tags locais, Python 3.9+ ou `uv` para `addon-auditor`, uma instalação local do WoW Forever para smoke tests.
- Dry-run não precisa de credenciais. A publicação live usa variáveis de ambiente; veja [Configuração](#configuração).

## Início rápido

```bash
git clone https://github.com/<your-login>/wow-forever-addon-factory.git
cd wow-forever-addon-factory
npm install
cp .env.example .env        # opcional; só para live
```

Crie uma execução e deixe o pipeline conduzi-la:

```bash
# 1. Registre a ideia e os critérios de aceite.
node pipeline/cli.mjs init my-addon \
  --name "MyAddon" \
  --description "A small quality-of-life addon for WoW Forever." \
  --must-have "feature one" \
  --must-have "feature two"

# O id é impresso, por exemplo 20261127-my-addon.
# 2. Rode todas as etapas. Para no primeiro gate com falha.
node pipeline/cli.mjs run 20261127-my-addon
```

`waf run` para no primeiro gate com falha e mostra o comando para repetir a etapa. O deploy é **dry-run por padrão**: nada é criado ou enviado sem `--live`.

O addon gerado vai para `addons/<AddonName>/` (ignorado pelo git neste repositório). Há um exemplo completo em [`examples/ForeverHello`](examples/ForeverHello).

### Etapas individuais

```bash
waf init       <slug> --name "Title" --description "..." --must-have "..."
waf research   <run-id> --query "cooldown timer" --directory-pages 6
waf analysis   <run-id> [--build --reason "..."]            # --build = decidir criar novo
waf develop    <run-id> --owner <gh-user>    # scaffold; --source <dir> para portar
waf test       <run-id> [--strict]
waf version    <run-id> --bump minor --notes "- Added ..."
waf deploy     <run-id> --owner <gh-user> --curse-id 123456 [--live]
waf verify     <run-id>
waf document   <run-id> [--vault ./vault]    # notas ligadas no Obsidian
waf document   --all                         # reconstruir todo o vault
waf knowledge  "<symptom>" [--limit 20]      # buscar erros conhecidos antes de diagnosticar
```

Aqui `waf` significa `node pipeline/cli.mjs`. Instale globalmente com `npm link` ou use `npm run waf -- <args>`.

Outros comandos:

```bash
waf list                    # todas as execuções
waf status <run-id>         # resumo do run.json em JSON
waf next <run-id>           # próxima etapa e comando exato
waf doctor                  # ambiente e credenciais
waf platform                # constantes e regras do Forever
npm test                    # node:test (32 testes)
npm run agents -- matrix    # papel -> provider/modelo
```

## Pipeline e gates

| Etapa | O que acontece | Gates principais | Artefato |
|---|---|---|---|
| **intake** | Ideia, must-have, nome, Interface alvo | `name`, `feature_spec`, `must_have`, `interface_target` | `run.json`, `spec.json` |
| **research** | API CurseForge, GitHub Search, catálogos Forever | `sources_attempted`, `candidates_found`, `forever_classified`, `coverage_complete`, `duplicate_screened` | `research.json` |
| **analysis** | Compatibilidade Forever, cobertura, manutenção, licença | `decision` (adopt/extend/fork/build), `rationale`, `no_existing_addon`, `forever_supported` | `analysis.json` |
| **develop** | Scaffold do template ou cópia de fontes | `toc_present`, `toc_interface` = 16001, `toc_files`, `lua_lint`, `xml_valid` | `develop.json`, addon |
| **test** | Auditoria interna + `addon-auditor` externo se houver; zip | `audit_errors`, `package_build`, `zip_toc`, `zip_interface` | `test.json`, `dist/*.zip` |
| **version** | Semver, `## Version` em todos os TOCs, changelog do git | `semver`, `toc_updated`, `changelog` | `version.json` |
| **deploy** | Repo GitHub + push via API HTTPS, tag/release, upload CurseForge | `github`, `curseforge`, `tag`, `live_confirmed` | `deploy.json` |
| **verify** | Reverifica zip/TOC, GitHub, CurseForge | `zip_interface`, `zip_installable`, `github_reachable`, `curseforge_tracked` | `verify.json` |
| **document** | Grafo Obsidian: execução, addon, release, erros, diagnósticos | `vault_ready`, `notes_written`, `diagnostics_logged`, `errors_indexed`, `links_resolve` | `document.json`, `vault/` |

O estado fica em `runs/<YYYYMMDD>-<slug>/run.json`: status, tentativas, gates, eventos. Gates são verificações executáveis, não texto no prompt; um gate com falha para o `waf run`.

## O que o template gera

- TOC `## Interface: 16001`, `## Version`, `## SavedVariables`, e opcionais `## X-Curse-Project-ID` / `## X-Wago-ID`.
- Lua 5.1 com estrutura de eventos/utilitários, sem `goto`, `//`, operadores bit a bit, `loadstring`, `RunScript`, `require`.
- Lint de Lua 5.1 e validação XML, incluindo regras de secure templates.
- `tools/validate.py` e `tools/package.py` para local/CI.
- `.pkgmeta`, `LICENSE`, `README.md`, `CHANGELOG.md`.
- `.github/workflows/ci.yml` e `release.yml` (BigWigsMods/packager `v2.7.0`, `-g 1.60.1`).
- Um zip com uma única pasta raiz e TOC Forever válido.

## Restrições do Forever

O núcleo aplica; detalhes em [docs/forever-platform.md](docs/forever-platform.md):

- Apenas **Lua 5.1**. Sem `goto`, `//`, operadores bit a bit, `loadstring`, `RunScript`, `require`, `io.*` ou `os.*` perigoso.
- **Secret values**: em combate alguns números não podem ser comparados ou somados. Verifique `issecretvalue`; a UI deve sobreviver a `nil`.
- **Realm ID** pode ser vazio; não crie chaves únicas sem fallback.
- **Ações protegidas** apenas via secure templates.
- Caminho de instalação: `World of Warcraft/_forever_/Interface/AddOns/<Addon>`.
- Cliente `1.60.1`, Interface `16001`, game version type id do CurseForge `88568`.

## Servidor MCP

É um transporte stdio fino sobre as mesmas etapas do CLI. Retorna JSON e nunca executa código arbitrário.

```bash
node mcp-server/server.mjs   # stderr: "wow-addon-factory MCP server ready (23 tools)"
```

Registre em `$DSH_HOME/profiles/<profile>/cordis.patch.yml` (trecho completo em [docs/mcp-tools.md](docs/mcp-tools.md)):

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

As ferramentas aparecem como `mcp__wow_addon_factory__*` em uma nova sessão. Operações live exigem `dryRun: false` (ferramentas de publicação) ou `live: true` **e** `confirmLive: true` (etapas). Lista completa: [docs/mcp-tools.md](docs/mcp-tools.md).

## Vault Obsidian

`waf document` grava um grafo ligado em `./vault` (pode ser trocado com `--vault <dir>` ou `WAF_VAULT_DIR`):

- **Addon** é o hub: execuções, releases, diagnósticos, erros abertos.
- **Execução** liga addon, release atual, tabela de erros de gates e diagnósticos.
- **Release** liga addon, execução, release anterior/próximo e os erros/diagnósticos daquela versão.
- **Erro** acumula ocorrências e liga addon, release e diagnóstico.
- **Diagnóstico** descreve uma tentativa de etapa e começa com `## Связи` (links).

Blocos gerados ficam entre `<!-- waf:start -->` / `<!-- waf:end -->`; o que você escrever fora é preservado. `waf document --all` reconstrói todas as execuções após atualizar a fábrica/template. Mais: [docs/obsidian.md](docs/obsidian.md).

## Papéis de agente e roteamento de modelos

Oito papéis: `orchestrator`, `researcher`, `analyst`, `developer`, `tester`, `release-manager`, `deployer`, `documentarian`. Limites e handoff em [docs/agent-roles.md](docs/agent-roles.md).

O roteamento fica em [`config/agent-models.json`](config/agent-models.json): DeepSeek em nuvem para contexto longo e análise, modelos Ollama locais para papéis mecânicos, com fallbacks declarados. Verifique:

```bash
npm run agents -- matrix
node core/agent-models.mjs check --ollama
```

A rota local é opcional. Sem Ollama, use modelos em nuvem na configuração ou o CLI sem agentes.

## Configuração

Copie `.env.example` para `.env` e preencha só o necessário:

| Variável | Uso |
|---|---|
| `GITHUB_TOKEN` | PAT do GitHub com permissões de criação de repo e contents (publicação live) |
| `GITHUB_OWNER` | Login/owner padrão dos addons publicados |
| `CURSEFORGE_API_KEY` | Chave somente leitura da CurseForge Core API (pesquisa/verificação) |
| `CF_API_TOKEN` | Token de autor do CurseForge para upload (**não** é a API key) |
| `CURSEFORGE_PROJECT_ID` | Id numérico de projeto padrão |
| `WAGO_API_TOKEN` / `WAGO_PROJECT_ID` | Publicação opcional no Wago Addons |
| `WOW_FOREVER_PATH` | Instalação local opcional do WoW Forever para smoke tests |
| `WAF_VAULT_DIR` | Diretório de vault padrão opcional |

Segredos são lidos apenas do ambiente do processo; schemas MCP nunca aceitam tokens como argumento. `.env` é ignorado pelo git. Nunca cole tokens em issues, commits ou logs.

## Modelo de segurança

- **Dry-run por padrão.** `waf deploy` e as ferramentas de publicação MCP não fazem nada destrutivo sem `--live` / `dryRun: false`.
- **Live exige confirmação explícita.** As etapas exigem `live: true` e `confirmLive: true`.
- **Primeiro arquivo do CurseForge é manual.** O projeto só passa na moderação após o primeiro upload no painel. Use `--first-upload-manual` e depois `--manual-upload-confirmed`.
- **Um owner por etapa.** Tester não edita código, developer não assina o próprio release, deployer não aprova o próprio deploy.
- **Redação.** Mensagens de erro passam por um filtro de tokens. Não registre o ambiente inteiro.

## Testes e CI

```bash
npm test          # node:test, 23 testes, sem rede
npm run test:ci   # mesma suíte para CI
```

Cobre TOC, Lua/XML, semver, changelog, empacotamento, merge de pesquisa, grafo do vault (incluindo links quebrados), roteamento de agentes e registro de ferramentas MCP. Usa diretórios temporários; a única fixture é [`examples/ForeverHello`](examples/ForeverHello). GitHub Actions roda em Node 20 e 22 via [`.github/workflows/ci.yml`](.github/workflows/ci.yml).

## Estrutura do repositório

```
wow-addon-factory/
  core/             # núcleo determinístico (ESM, sem build)
  pipeline/         # CLI e etapas
  mcp-server/       # servidor MCP stdio
  templates/addon/  # template de addon
  examples/         # addon de exemplo gerado
  addons/           # seus addons gerados (git-ignored)
  runs/             # estado e artefatos (git-ignored)
  vault/            # base Obsidian (git-ignored)
  agents/           # instruções de papéis
  skills/           # skills de agentes
  docs/             # documentação e ADRs
  test/             # node:test + entrada de smoke MCP
```

## Documentação

- [Arquitetura](docs/architecture.md)
- [Pipeline e gates](docs/pipeline.md)
- [Plataforma WoW Forever](docs/forever-platform.md)
- [Ferramentas MCP](docs/mcp-tools.md)
- [GitHub Actions](docs/github-actions.md)
- [CurseForge](docs/curseforge.md)
- [Agentes e handoff](docs/agent-roles.md)
- [Vault Obsidian](docs/obsidian.md)
- [Roteamento de modelos](docs/model-routing.md)
- [ADRs](docs/adr/)

## Limitações conhecidas

- `addon-auditor` é opcional. Sem ele, a auditoria fallback é usada e registrada em `test.json`.
- Publicação live no GitHub/CurseForge exige seus tokens e um project id real; em um clone novo, o dry-run é o caminho testado.
- CurseForge sem API key retorna 0 candidatos e marca a fonte como `blocked`, não uma lista vazia silenciosa.
- Alguns ambientes proíbem processos filhos. A publicação usa a Git Data API via HTTPS; `git` local só é necessário para changelog/tags e degrada com segurança.

## Contribuição

Issues e pull requests são bem-vindos. Leia [CONTRIBUTING.md](CONTRIBUTING.md) e [SECURITY.md](SECURITY.md). Não faça commit de addons gerados, estado de execuções, conteúdo do vault ou credenciais.

## Licença

MIT. Veja [LICENSE](LICENSE). O template e as skills podem ser usados nos seus addons; mantenha a atribuição ao fazer fork de addons de terceiros.
