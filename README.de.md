# WoW Forever Addon-Fabrik

[English](README.md) | [Русский](README.ru.md) | [简体中文](README.zh-CN.md) | [Español](README.es.md) | **Deutsch** | [Français](README.fr.md) | [Português (BR)](README.pt-BR.md) | [日本語](README.ja.md)

Eine „research-first“-Fabrik für **World of Warcraft: Forever**-Addons (Client `1.60.1`, TOC `## Interface: 16001`, Lua 5.1, Mainline-API). Sie deckt den gesamten Lebenszyklus ab:

```
intake -> research -> analysis -> develop -> test -> version -> deploy -> verify -> document
```

Die Fabrik ist das Werkzeug, die Vorlage, die Qualitätsgates und die Anweisungen für Agenten. Jedes erzeugte Addon gehört in ein **eigenes** GitHub-Repository und wird auf CurseForge (Forever) und optional Wago veröffentlicht.

Grundregel: **Erst beweisen, dass das Addon noch nicht existiert.** Wenn ein ähnliches Addon bereits auf Forever läuft, ist Übernehmen, Erweitern oder Forken meist günstiger als neu zu schreiben. Entscheidung und Begründung stehen in `analysis.json`, nicht im Chat.

**Die Pipeline stoppt hart**, wenn ein ähnliches Forever-Addon gefunden wird (`blocked`, nicht failed): `develop` schreibt nichts, bis du es übernimmst/erweiterst/forkst oder `--build --reason "warum das neu sein muss"` übergibst.

Ist eine Suchquelle nicht erreichbar (kein `CURSEFORGE_API_KEY`, abgelehnter GitHub-Token), stoppt auch research, statt Einzigartigkeit vorzutäuschen; `--allow-partial` akzeptiert eine unvollständige Prüfung ausdrücklich.

> Status: `0.1.0`, früh. CLI, MCP-Schemata und Vault-Format können sich ändern. Dry-Run ist getestet; Live-Veröffentlichung braucht eigene Zugangsdaten.

---

## Warum

Die meisten Generatoren enden bei „hier ist eine Lua-Datei“. Hier ist ein Addon ein kleines Release: Vorrecherche, Forever-Kompatibilität, Gates für das Scaffold, Lua-5.1-Lint, gültiges Zip, Versionierung, Veröffentlichung über die GitHub-API, erneute Prüfung des Artefakts und eine verlinkte Wissensdatenbank aller Fehler.

| Schicht | Ort | Aufgabe |
|---|---|---|
| Deterministischer Kern | `core/` | TOC, Lua 5.1, XML, Packaging, Semver, GitHub-API, CurseForge-API, Recherche, Audit, Run-Status |
| Pipeline-CLI (`waf`) | `pipeline/` | Stages, Gates, Artefakte, Befehle für Menschen und Agenten |
| MCP-Server | `mcp-server/server.mjs` | 23 stdio-Tools: Recherche, Entwicklung, Test, Deployment, Dokumentation, Modell-Routing |
| Addon-Vorlage | `templates/addon/` | TOC 16001, Lua-Gerüst, `.pkgmeta`, CI und Release-Workflow |
| Agenten | `agents/` | Rollen, Verantwortungsgrenzen, Übergabe |
| Skills | `skills/` | Schritt-für-Schritt-Anweisungen je Stage |
| Obsidian-Vault | `vault/` (generiert) | Verlinkter Graph aus Runs, Addons, Releases, Diagnosen und Gate-Fehlern |
| Dokumentation | `docs/` | Plattform, Pipeline, GitHub Actions, CurseForge, MCP, Modelle, ADRs |

## Voraussetzungen

- **Node.js 20+** und npm. Das ist die einzige harte Anforderung.
- Optional: `git` für lokale Changelogs/Tags, Python 3.9+ oder `uv` für `addon-auditor`, eine lokale WoW-Forever-Installation für Smoke-Checks.
- Dry-Run braucht keine Zugangsdaten. Live-Veröffentlichung nutzt Umgebungsvariablen; siehe [Konfiguration](#konfiguration).

## Schnellstart

```bash
git clone https://github.com/<your-login>/wow-forever-addon-factory.git
cd wow-forever-addon-factory
npm install
cp .env.example .env        # optional; nur für Live nötig
```

Einen Run anlegen und die Pipeline laufen lassen:

```bash
# 1. Idee und Abnahmekriterien erfassen.
node pipeline/cli.mjs init my-addon \
  --name "MyAddon" \
  --description "A small quality-of-life addon for WoW Forever." \
  --must-have "feature one" \
  --must-have "feature two"

# Die Run-ID wird ausgegeben, z. B. 20261127-my-addon.
# 2. Alle Stages ausführen. Stoppt beim ersten fehlgeschlagenen Gate.
node pipeline/cli.mjs run 20261127-my-addon
```

`waf run` stoppt beim ersten fehlgeschlagenen Gate und nennt den Befehl zum Wiederholen. Deployment ist standardmäßig **Dry-Run**: Ohne `--live` wird nichts erstellt oder hochgeladen.

Das Addon landet in `addons/<AddonName>/` (in diesem Repository git-ignoriert). Ein vollständiges Beispiel liegt in [`examples/ForeverHello`](examples/ForeverHello).

### Einzelne Stages

```bash
waf init       <slug> --name "Title" --description "..." --must-have "..."
waf research   <run-id> --query "cooldown timer" --directory-pages 6
waf analysis   <run-id> [--build --reason "..."]            # --build = bewusst neu bauen
waf develop    <run-id> --owner <gh-user>    # Scaffold; --source <dir> zum Portieren
waf test       <run-id> [--strict]
waf version    <run-id> --bump minor --notes "- Added ..."
waf deploy     <run-id> --owner <gh-user> --curse-id 123456 [--live]
waf verify     <run-id>
waf document   <run-id> [--vault ./vault]    # verlinkte Obsidian-Notizen
waf document   --all                         # gesamten Vault neu bauen
waf knowledge  "<symptom>" [--limit 20]      # bekannte Fehler vor erneuter Diagnose suchen
```

`waf` bedeutet hier `node pipeline/cli.mjs`. Global installieren mit `npm link` oder `npm run waf -- <args>` nutzen.

Weitere Befehle:

```bash
waf list                    # alle Runs
waf status <run-id>         # run.json als JSON
waf next <run-id>           # nächste Stage und exakter Befehl
waf doctor                  # Umgebung und Zugangsdaten
waf platform                # Forever-Konstanten und Regeln
npm test                    # node:test (32 Tests)
npm run agents -- matrix    # Rolle -> Provider/Modell
```

## Pipeline und Gates

| Stage | Was passiert | Wichtige Gates | Artefakt |
|---|---|---|---|
| **intake** | Idee, Must-haves, Name, Ziel-Interface | `name`, `feature_spec`, `must_have`, `interface_target` | `run.json`, `spec.json` |
| **research** | CurseForge-API, GitHub Search, Forever-Kataloge | `sources_attempted`, `candidates_found`, `forever_classified`, `coverage_complete`, `duplicate_screened` | `research.json` |
| **analysis** | Forever-Kompatibilität, Abdeckung, Wartung, Lizenz | `decision` (adopt/extend/fork/build), `rationale`, `no_existing_addon`, `forever_supported` | `analysis.json` |
| **develop** | Scaffold aus Vorlage oder Kopie vorhandener Quellen | `toc_present`, `toc_interface` = 16001, `toc_files`, `lua_lint`, `xml_valid` | `develop.json`, Addon |
| **test** | Interner Audit + externer `addon-auditor` falls verfügbar; Zip | `audit_errors`, `package_build`, `zip_toc`, `zip_interface` | `test.json`, `dist/*.zip` |
| **version** | Semver, `## Version` in allen TOCs, Changelog aus git | `semver`, `toc_updated`, `changelog` | `version.json` |
| **deploy** | GitHub-Repo + Push über HTTPS-API, Tag/Release, CurseForge-Upload | `github`, `curseforge`, `tag`, `live_confirmed` | `deploy.json` |
| **verify** | Zip/TOC, GitHub und CurseForge erneut prüfen | `zip_interface`, `zip_installable`, `github_reachable`, `curseforge_tracked` | `verify.json` |
| **document** | Obsidian-Graph: Run, Addon, Release, Gate-Fehler, Diagnosen | `vault_ready`, `notes_written`, `diagnostics_logged`, `errors_indexed`, `links_resolve` | `document.json`, `vault/` |

Der Run-Status liegt in `runs/<YYYYMMDD>-<slug>/run.json`: Status, Versuche, Gates, Ereignisse. Gates sind ausführbare Prüfungen, kein Text im Prompt; ein fehlgeschlagenes Gate stoppt `waf run`.

## Was die Vorlage erzeugt

- TOC `## Interface: 16001`, `## Version`, `## SavedVariables`, optional `## X-Curse-Project-ID` / `## X-Wago-ID`.
- Lua 5.1 mit Event-/Utility-Gerüst, ohne `goto`, `//`, Bitoperatoren, `loadstring`, `RunScript`, `require`.
- Lua-5.1-Lint und XML-Validierung inklusive Secure-Template-Regeln.
- `tools/validate.py` und `tools/package.py` für lokal/CI.
- `.pkgmeta`, `LICENSE`, `README.md`, `CHANGELOG.md`.
- `.github/workflows/ci.yml` und `release.yml` (BigWigsMods/packager `v2.7.0`, `-g 1.60.1`).
- Ein Zip mit genau einem obersten Ordner und gültigem Forever-TOC.

## Forever-Plattformregeln

Der Kern erzwingt sie; Details in [docs/forever-platform.md](docs/forever-platform.md):

- Nur **Lua 5.1**. Kein `goto`, `//`, Bitoperatoren, `loadstring`, `RunScript`, `require`, `io.*` oder gefährliches `os.*`.
- **Secret Values**: Im Kampf lassen sich manche Zahlen nicht vergleichen oder addieren. `issecretvalue` prüfen; UI muss `nil` überleben.
- **Realm ID** kann leer sein; keine eindeutigen Schlüssel ohne Fallback bauen.
- **Geschützte Aktionen** nur über Secure Templates.
- Installationspfad: `World of Warcraft/_forever_/Interface/AddOns/<Addon>`.
- Client `1.60.1`, Interface `16001`, CurseForge Game-Version-Type-ID `88568`.

## MCP-Server

Der Server ist ein dünner stdio-Transport über denselben Stages wie die CLI. Er liefert JSON und führt keinen beliebigen Code aus.

```bash
node mcp-server/server.mjs   # stderr: "wow-addon-factory MCP server ready (23 tools)"
```

Registrierung in `$DSH_HOME/profiles/<profile>/cordis.patch.yml` (vollständiges Beispiel in [docs/mcp-tools.md](docs/mcp-tools.md)):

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

Tools erscheinen in einer neuen Sitzung als `mcp__wow_addon_factory__*`. Live-Operationen verlangen `dryRun: false` (Publish-Tools) oder `live: true` **und** `confirmLive: true` (Stages). Vollständige Liste: [docs/mcp-tools.md](docs/mcp-tools.md).

## Obsidian-Vault

`waf document` schreibt einen verlinkten Graphen nach `./vault` (überschreibbar mit `--vault <dir>` oder `WAF_VAULT_DIR`):

- **Addon** ist der Hub: Runs, Releases, Diagnosen, offene Fehler.
- **Run** verlinkt Addon, aktuelles Release, Gate-Fehlertabelle und Diagnosen.
- **Release** verlinkt Addon, Run, vorheriges/nächstes Release sowie Fehler und Diagnosen dieser Version.
- **Fehler** sammelt Vorkommen und verlinkt Addon, Release und Diagnose.
- **Diagnose** beschreibt einen Stage-Versuch und beginnt mit `## Связи` (Links).

Generierte Blöcke liegen zwischen `<!-- waf:start -->` / `<!-- waf:end -->`; manuell Geschriebenes außerhalb bleibt erhalten. `waf document --all` baut nach Fabrik-/Vorlagen-Updates alle Runs neu. Mehr: [docs/obsidian.md](docs/obsidian.md).

## Agentenrollen und Modell-Routing

Acht Rollen: `orchestrator`, `researcher`, `analyst`, `developer`, `tester`, `release-manager`, `deployer`, `documentarian`. Grenzen und Übergabe in [docs/agent-roles.md](docs/agent-roles.md).

Routing liegt in [`config/agent-models.json`](config/agent-models.json): Cloud-DeepSeek für langen Kontext und Analyse, lokale Ollama-Modelle für mechanische Rollen, mit erklärten Fallbacks. Prüfen:

```bash
npm run agents -- matrix
node core/agent-models.mjs check --ollama
```

Lokales Routing ist optional. Ohne Ollama Cloud-Modelle in der Konfiguration eintragen oder die CLI ohne Agenten nutzen.

## Konfiguration

`.env.example` nach `.env` kopieren und nur Nötiges ausfüllen:

| Variable | Zweck |
|---|---|
| `GITHUB_TOKEN` | GitHub-PAT mit Rechten für Repo-Erstellung und Contents (Live-Publish) |
| `GITHUB_OWNER` | Standard-Login/Owner für veröffentlichte Addons |
| `CURSEFORGE_API_KEY` | Read-only-Key der CurseForge Core API (Recherche/Verifikation) |
| `CF_API_TOKEN` | CurseForge-Author-Token für Uploads (**nicht** der API-Key) |
| `CURSEFORGE_PROJECT_ID` | Standardmäßige numerische CurseForge-Projekt-ID |
| `WAGO_API_TOKEN` / `WAGO_PROJECT_ID` | Optionales Wago-Addons-Publishing |
| `WOW_FOREVER_PATH` | Optionale lokale WoW-Forever-Installation für Smoke-Checks |
| `WAF_VAULT_DIR` | Optionales Standard-Vault-Verzeichnis |

Secrets werden nur aus der Prozessumgebung gelesen; MCP-Schemata akzeptieren keine Tokens als Argumente. `.env` ist git-ignoriert. Tokens niemals in Issues, Commits oder Logs einfügen.

## Sicherheitsmodell

- **Dry-Run ist Standard.** `waf deploy` und MCP-Publish-Tools tun ohne `--live` / `dryRun: false` nichts Zerstörendes.
- **Live braucht ausdrückliche Bestätigung.** Stage-Tools verlangen `live: true` und `confirmLive: true`.
- **Erste CurseForge-Datei manuell.** Ein Projekt besteht die Moderation erst nach dem ersten Upload im Dashboard. `--first-upload-manual`, danach `--manual-upload-confirmed`.
- **Ein Owner pro Stage.** Tester ändert keinen Code, Developer signiert nicht sein eigenes Release, Deployer genehmigt nicht sein eigenes Deployment.
- **Redaktion.** Fehlermeldungen laufen durch einen Token-Filter. Nie die gesamte Umgebung loggen.

## Tests und CI

```bash
npm test          # node:test, 23 Tests, ohne Netzwerk
npm run test:ci   # gleiche Suite für CI
```

Abgedeckt: TOC-Parsing, Lua/XML, Semver, Changelog, Packaging, Research-Merge, Vault-Graph (inkl. toter Links), Agent-Routing und MCP-Tool-Registry. Tests nutzen temporäre Verzeichnisse; einzige Fixture ist [`examples/ForeverHello`](examples/ForeverHello). GitHub Actions läuft auf Node 20 und 22 über [`.github/workflows/ci.yml`](.github/workflows/ci.yml).

## Repository-Struktur

```
wow-addon-factory/
  core/             # deterministischer Kern (ESM, kein Build)
  pipeline/         # CLI und Stages
  mcp-server/       # stdio-MCP-Server
  templates/addon/  # Addon-Vorlage
  examples/         # generiertes Beispiel-Addon
  addons/           # deine Addons (git-ignored)
  runs/             # Run-Status und Artefakte (git-ignored)
  vault/            # Obsidian-Wissensbasis (git-ignored)
  agents/           # Rollenanweisungen
  skills/           # Agent-Skills
  docs/             # Dokumentation und ADRs
  test/             # node:test + MCP-Smoke-Eingabe
```

## Dokumentation

- [Architektur](docs/architecture.md)
- [Pipeline und Gates](docs/pipeline.md)
- [WoW-Forever-Plattform](docs/forever-platform.md)
- [MCP-Tools](docs/mcp-tools.md)
- [GitHub Actions](docs/github-actions.md)
- [CurseForge](docs/curseforge.md)
- [Agenten und Übergabe](docs/agent-roles.md)
- [Obsidian-Vault](docs/obsidian.md)
- [Modell-Routing](docs/model-routing.md)
- [ADRs](docs/adr/)

## Bekannte Grenzen

- `addon-auditor` ist optional. Ohne ihn läuft der Fallback-Audit und wird in `test.json` vermerkt.
- Live-Publishing bei GitHub/CurseForge braucht eigene Tokens und eine echte Projekt-ID; im frischen Clone ist der Dry-Run getestet.
- CurseForge ohne API-Key liefert 0 Kandidaten und markiert die Quelle als `blocked`, statt still eine leere Liste.
- Manche Umgebungen verbieten Kindprozesse. GitHub-Publishing nutzt daher die HTTPS-Git-Data-API; lokales `git` ist nur für Changelog/Tags nötig und degradiert sicher.

## Mitwirken

Issues und Pull Requests sind willkommen. Bitte zuerst [CONTRIBUTING.md](CONTRIBUTING.md) und [SECURITY.md](SECURITY.md) lesen. Keine generierten Addons, Run-Zustände, Vault-Inhalte oder Zugangsdaten committen.

## Lizenz

MIT. Siehe [LICENSE](LICENSE). Vorlage und Skills dürfen in eigenen Addons verwendet werden; Attribution beim Forken fremder Addons erhalten.
