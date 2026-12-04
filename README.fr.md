# Usine d'addons WoW Forever

[English](README.md) | [Русский](README.ru.md) | [简体中文](README.zh-CN.md) | [Español](README.es.md) | [Deutsch](README.de.md) | **Français** | [Português (BR)](README.pt-BR.md) | [日本語](README.ja.md)

Une usine d'addons « research-first » pour **World of Warcraft: Forever** (client `1.60.1`, TOC `## Interface: 16001`, Lua 5.1, API mainline). Elle couvre tout le cycle :

```
intake -> research -> analysis -> develop -> test -> version -> deploy -> verify -> document
```

L'usine fournit les outils, le modèle, les portes de qualité et les instructions pour agents. Chaque addon produit doit vivre dans **son propre** dépôt GitHub et être publié sur CurseForge (Forever), éventuellement sur Wago.

Règle principale : **prouver d'abord que l'addon n'existe pas déjà.** Si un addon similaire fonctionne sur Forever, l'adopter, l'étendre ou le forker coûte généralement moins cher que de le réécrire. La décision et sa justification sont dans `analysis.json`, pas dans le chat.

**Le pipeline s'arrête net** lorsqu'un addon Forever similaire est trouvé (`blocked`, pas failed) : `develop` n'écrit rien tant que vous ne l'adoptez/étendez/forquez pas ou ne passez pas `--build --reason "pourquoi ce doit être nouveau"`.

Si une source de recherche est indisponible (pas de `CURSEFORGE_API_KEY`, jeton GitHub refusé), research s'arrête aussi au lieu de prétendre à l'unicité ; `--allow-partial` accepte explicitement une vérification incomplète.

> Statut : `0.1.0`, précoce. Le CLI, les schémas MCP et le format du vault peuvent évoluer. Le dry-run est testé ; la publication live exige vos propres identifiants.

---

## Pourquoi

La plupart des générateurs s'arrêtent à « voici un fichier Lua ». Ici, un addon est une petite release : recherche d'antériorité, classification de compatibilité Forever, portes sur le squelette, lint Lua 5.1, zip valide, versionnage, publication via l'API GitHub, re-vérification de l'artefact et base de connaissances liée de chaque échec.

| Couche | Où | Rôle |
|---|---|---|
| Cœur déterministe | `core/` | TOC, Lua 5.1, XML, packaging, semver, API GitHub, API CurseForge, recherche, audit, état d'exécution |
| CLI pipeline (`waf`) | `pipeline/` | Étapes, portes, artefacts, commandes pour humains et agents |
| Serveur MCP | `mcp-server/server.mjs` | 23 outils stdio : recherche, développement, test, déploiement, documentation, routage de modèles |
| Modèle d'addon | `templates/addon/` | TOC 16001, squelette Lua, `.pkgmeta`, CI et workflow de release |
| Agents | `agents/` | Rôles, périmètres, passation |
| Skills | `skills/` | Instructions pas à pas par étape |
| Vault Obsidian | `vault/` (généré) | Graphe lié : exécutions, addons, releases, diagnostics et erreurs de portes |
| Documentation | `docs/` | Plateforme, pipeline, GitHub Actions, CurseForge, MCP, modèles, ADR |

## Prérequis

- **Node.js 20+** et npm. C'est la seule exigence obligatoire.
- Optionnel : `git` pour les changelogs/tags locaux, Python 3.9+ ou `uv` pour `addon-auditor`, une installation locale de WoW Forever pour les smoke tests.
- Le dry-run ne demande aucun identifiant. La publication live utilise des variables d'environnement ; voir [Configuration](#configuration).

## Démarrage rapide

```bash
git clone https://github.com/<your-login>/wow-forever-addon-factory.git
cd wow-forever-addon-factory
npm install
cp .env.example .env        # optionnel ; seulement pour le live
```

Créez une exécution puis laissez le pipeline la conduire :

```bash
# 1. Consigner l'idée et les critères d'acceptation.
node pipeline/cli.mjs init my-addon \
  --name "MyAddon" \
  --description "A small quality-of-life addon for WoW Forever." \
  --must-have "feature one" \
  --must-have "feature two"

# L'id est affiché, par ex. 20261127-my-addon.
# 2. Exécuter toutes les étapes. Arrêt à la première porte en échec.
node pipeline/cli.mjs run 20261127-my-addon
```

`waf run` s'arrête à la première porte en échec et affiche la commande pour relancer l'étape. Le déploiement est en **dry-run par défaut** : rien n'est créé ni téléversé sans `--live`.

L'addon généré va dans `addons/<AddonName>/` (ignoré par git dans ce dépôt). Un exemple complet est fourni dans [`examples/ForeverHello`](examples/ForeverHello).

### Étapes individuelles

```bash
waf init       <slug> --name "Title" --description "..." --must-have "..."
waf research   <run-id> --query "cooldown timer" --directory-pages 6
waf analysis   <run-id> [--build --reason "..."]            # --build = choisir de créer nouveau
waf develop    <run-id> --owner <gh-user>    # squelette ; --source <dir> pour porter
waf test       <run-id> [--strict]
waf version    <run-id> --bump minor --notes "- Added ..."
waf deploy     <run-id> --owner <gh-user> --curse-id 123456 [--live]
waf verify     <run-id>
waf document   <run-id> [--vault ./vault]    # notes Obsidian liées
waf document   --all                         # reconstruire tout le vault
waf knowledge  "<symptom>" [--limit 20]      # chercher les erreurs connues avant de diagnostiquer
```

Ici `waf` signifie `node pipeline/cli.mjs`. Installation globale avec `npm link`, ou `npm run waf -- <args>`.

Autres commandes :

```bash
waf list                    # toutes les exécutions
waf status <run-id>         # résumé de run.json en JSON
waf next <run-id>           # étape suivante et commande exacte
waf doctor                  # environnement et identifiants
waf platform                # constantes et règles Forever
npm test                    # node:test suite (45 tests)
npm run agents -- matrix    # rôle -> provider/modèle
```

## Pipeline et portes

| Étape | Ce qui se passe | Portes clés | Artefact |
|---|---|---|---|
| **intake** | Idée, must-have, nom, Interface cible | `name`, `feature_spec`, `must_have`, `interface_target` | `run.json`, `spec.json` |
| **research** | API CurseForge, GitHub Search, catalogues Forever | `sources_attempted`, `candidates_found`, `forever_classified`, `coverage_complete`, `duplicate_screened` | `research.json` |
| **analysis** | Compatibilité Forever, couverture, maintenance, licence | `decision` (adopt/extend/fork/build), `rationale`, `no_existing_addon`, `forever_supported` | `analysis.json` |
| **develop** | Squelette depuis le modèle ou copie de sources | `toc_present`, `toc_interface` = 16001, `toc_files`, `lua_lint`, `xml_valid` | `develop.json`, addon |
| **test** | Audit interne + `addon-auditor` externe si présent ; zip | `audit_errors`, `package_build`, `zip_toc`, `zip_interface` | `test.json`, `dist/*.zip` |
| **version** | Semver, `## Version` dans tous les TOC, changelog depuis git | `semver`, `toc_updated`, `changelog` | `version.json` |
| **deploy** | Dépôt GitHub + push via API HTTPS, tag/release, upload CurseForge | `github`, `curseforge`, `tag`, `live_confirmed` | `deploy.json` |
| **verify** | Re-contrôle zip/TOC, GitHub, CurseForge | `zip_interface`, `zip_installable`, `github_reachable`, `curseforge_tracked` | `verify.json` |
| **document** | Graphe Obsidian : exécution, addon, release, erreurs, diagnostics | `vault_ready`, `notes_written`, `diagnostics_logged`, `errors_indexed`, `links_resolve` | `document.json`, `vault/` |

L'état vit dans `runs/<YYYYMMDD>-<slug>/run.json` : statuts, tentatives, portes, événements. Les portes sont des vérifications exécutables, pas du texte dans un prompt ; une porte en échec arrête `waf run`.

## Ce que génère le modèle

- TOC `## Interface: 16001`, `## Version`, `## SavedVariables`, et éventuellement `## X-Curse-Project-ID` / `## X-Wago-ID`.
- Lua 5.1 avec squelette événements/utilitaires, sans `goto`, `//`, opérateurs binaires, `loadstring`, `RunScript`, `require`.
- Lint Lua 5.1 et validation XML, y compris les règles de secure templates.
- `tools/validate.py` et `tools/package.py` pour local/CI.
- `.pkgmeta`, `LICENSE`, `README.md`, `CHANGELOG.md`.
- `.github/workflows/ci.yml` et `release.yml` (BigWigsMods/packager `v2.7.0`, `-g 1.60.1`).
- Un zip avec un seul dossier racine et un TOC Forever valide.

## Contraintes Forever

Le cœur les applique ; voir [docs/forever-platform.md](docs/forever-platform.md) :

- **Lua 5.1** uniquement. Pas de `goto`, `//`, opérateurs binaires, `loadstring`, `RunScript`, `require`, `io.*` ni `os.*` dangereux.
- **Secret values** : en combat, certains nombres ne peuvent être comparés ou additionnés. Vérifiez `issecretvalue` ; l'UI doit supporter `nil`.
- **Realm ID** peut être vide ; pas de clés uniques sans fallback.
- **Actions protégées** uniquement via secure templates.
- Chemin d'installation : `World of Warcraft/_forever_/Interface/AddOns/<Addon>`.
- Client `1.60.1`, Interface `16001`, game version type id CurseForge `88568`.

## Serveur MCP

Transport stdio fin au-dessus des mêmes étapes que le CLI. Il renvoie du JSON et n'exécute jamais de code arbitraire.

```bash
node mcp-server/server.mjs   # stderr: "wow-addon-factory MCP server ready (24 tools)"
```

Enregistrement dans `$DSH_HOME/profiles/<profile>/cordis.patch.yml` (extrait complet dans [docs/mcp-tools.md](docs/mcp-tools.md)) :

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

Les outils apparaissent en `mcp__wow_addon_factory__*` dans une nouvelle session. Les opérations live exigent `dryRun: false` (outils de publication) ou `live: true` **et** `confirmLive: true` (étapes). Liste complète : [docs/mcp-tools.md](docs/mcp-tools.md).

## Vault Obsidian

`waf document` écrit un graphe lié dans `./vault` (remplaçable par `--vault <dir>` ou `WAF_VAULT_DIR`) :

- **Addon** est le hub : exécutions, releases, diagnostics, erreurs ouvertes.
- **Exécution** lie l'addon, la release courante, le tableau des erreurs de portes et les diagnostics.
- **Release** lie l'addon, l'exécution, la release précédente/suivante, les erreurs et diagnostics de cette version.
- **Erreur** accumule les occurrences et lie addon, release et diagnostic.
- **Diagnostic** décrit une tentative d'étape et commence par `## Связи` (liens).

Les blocs générés sont entre `<!-- waf:start -->` / `<!-- waf:end -->` ; ce que vous écrivez en dehors est conservé. `waf document --all` reconstruit toutes les exécutions après une mise à jour de l'usine/modèle. Plus : [docs/obsidian.md](docs/obsidian.md).

## Rôles d'agents et routage des modèles

Huit rôles : `orchestrator`, `researcher`, `analyst`, `developer`, `tester`, `release-manager`, `deployer`, `documentarian`. Périmètres et passation dans [docs/agent-roles.md](docs/agent-roles.md).

Le routage est dans [`config/agent-models.json`](config/agent-models.json) : DeepSeek cloud pour le contexte long et l'analyse, modèles Ollama locaux pour les rôles mécaniques, avec fallbacks déclarés. Vérification :

```bash
npm run agents -- matrix
node core/agent-models.mjs check --ollama
```

La route locale est optionnelle. Sans Ollama, utilisez des modèles cloud dans la configuration ou le CLI sans agents.

## Configuration

Copiez `.env.example` vers `.env` et remplissez seulement le nécessaire :

| Variable | Usage |
|---|---|
| `GITHUB_TOKEN` | PAT GitHub avec droits de création de dépôt et contents (publication live) |
| `GITHUB_OWNER` | Login/owner par défaut des addons publiés |
| `CURSEFORGE_API_KEY` | Clé en lecture seule CurseForge Core API (recherche/vérification) |
| `CF_API_TOKEN` | Jeton auteur CurseForge pour l'upload (**pas** la clé API) |
| `CURSEFORGE_PROJECT_ID` | Id numérique de projet CurseForge par défaut |
| `WAGO_API_TOKEN` / `WAGO_PROJECT_ID` | Publication Wago Addons optionnelle |
| `WOW_FOREVER_PATH` | Installation locale WoW Forever optionnelle pour les smoke tests |
| `WAF_VAULT_DIR` | Répertoire de vault par défaut optionnel |

Les secrets sont lus uniquement dans l'environnement du processus ; les schémas MCP n'acceptent jamais de jeton en argument. `.env` est ignoré par git. Ne collez jamais de jeton dans une issue, un commit ou un log.

## Modèle de sécurité

- **Dry-run par défaut.** `waf deploy` et les outils de publication MCP ne font rien de destructif sans `--live` / `dryRun: false`.
- **Le live exige une confirmation explicite.** Les étapes exigent `live: true` et `confirmLive: true`.
- **Premier fichier CurseForge manuel.** Le projet n'est modéré qu'après le premier upload dans le dashboard. Utilisez `--first-upload-manual` puis `--manual-upload-confirmed`.
- **Un owner par étape.** Le tester ne modifie pas le code, le developer ne signe pas sa propre release, le deployer n'approuve pas son déploiement.
- **Rédaction.** Les messages d'erreur passent par un filtre de jetons. Ne loguez pas tout l'environnement.

## Tests et CI

```bash
npm test          # node:test, 45 tests, sans réseau
npm run test:ci   # même suite pour la CI
```

Couvre TOC, Lua/XML, semver, changelog, packaging, fusion de recherche, graphe du vault (dont liens cassés), routage d'agents et registre d'outils MCP. Les tests utilisent des répertoires temporaires ; la seule fixture est [`examples/ForeverHello`](examples/ForeverHello). GitHub Actions exécute la suite sur Node 20 et 22 via [`.github/workflows/ci.yml`](.github/workflows/ci.yml).

## Structure du dépôt

```
wow-addon-factory/
  core/             # cœur déterministe (ESM, sans build)
  pipeline/         # CLI et étapes
  mcp-server/       # serveur MCP stdio
  templates/addon/  # modèle d'addon
  examples/         # addon d'exemple généré
  addons/           # vos addons générés (git-ignored)
  runs/             # état et artefacts (git-ignored)
  vault/            # base Obsidian (git-ignored)
  agents/           # instructions des rôles
  skills/           # skills d'agents
  docs/             # documentation et ADR
  test/             # node:test + entrée smoke MCP
```

## Documentation

- [Architecture](docs/architecture.md)
- [Pipeline et portes](docs/pipeline.md)
- [Plateforme WoW Forever](docs/forever-platform.md)
- [Outils MCP](docs/mcp-tools.md)
- [GitHub Actions](docs/github-actions.md)
- [CurseForge](docs/curseforge.md)
- [Agents et passation](docs/agent-roles.md)
- [Vault Obsidian](docs/obsidian.md)
- [Routage des modèles](docs/model-routing.md)
- [ADR](docs/adr/)

## Limites connues

- `addon-auditor` est optionnel. Sans lui, un audit fallback est utilisé et consigné dans `test.json`.
- La publication live GitHub/CurseForge exige vos jetons et un vrai project id ; sur un clone neuf, c'est le dry-run qui est testé.
- CurseForge sans clé API renvoie 0 candidat et marque la source `blocked`, pas une liste vide silencieuse.
- Certains environnements interdisent les processus enfants. La publication utilise donc l'API Git Data en HTTPS ; `git` local ne sert qu'au changelog/tags et se dégrade proprement.

## Contribution

Issues et pull requests bienvenus. Lisez [CONTRIBUTING.md](CONTRIBUTING.md) et [SECURITY.md](SECURITY.md). Ne committez pas d'addons générés, d'état d'exécution, de contenu de vault ou d'identifiants.

## Licence

MIT. Voir [LICENSE](LICENSE). Le modèle et les skills sont utilisables dans vos addons ; conservez l'attribution lors d'un fork d'addon tiers.
