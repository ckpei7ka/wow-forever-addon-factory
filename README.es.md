# Fábrica de addons para WoW Forever

[English](README.md) | [Русский](README.ru.md) | [简体中文](README.zh-CN.md) | **Español** | [Deutsch](README.de.md) | [Français](README.fr.md) | [Português (BR)](README.pt-BR.md) | [日本語](README.ja.md)

Una fábrica de addons “research-first” para **World of Warcraft: Forever** (cliente `1.60.1`, TOC `## Interface: 16001`, Lua 5.1, API mainline). Cubre el ciclo completo:

```
intake -> research -> analysis -> develop -> test -> version -> deploy -> verify -> document
```

La fábrica es el conjunto de herramientas, la plantilla, las puertas de calidad y las instrucciones para agentes. Cada addon generado debe vivir en su **propio** repositorio de GitHub y publicarse en CurseForge (Forever) y, opcionalmente, en Wago.

Regla principal: **demuestra primero que el addon no existe ya.** Si un addon similar funciona en Forever, suele ser más barato adoptarlo, extenderlo o hacer fork que reescribirlo. La decisión y su justificación se guardan en `analysis.json`, no en el chat.

**La pipeline se detiene en firme** cuando encuentra un addon similar para Forever (`blocked`, no failed): `develop` no escribe nada hasta que lo adoptes/extiendas/forks o pases `--build --reason "por qué debe ser nuevo"`.

Si una fuente de búsqueda no está disponible (sin `CURSEFORGE_API_KEY`, token de GitHub rechazado), research también se detiene en vez de fingir unicidad; `--allow-partial` acepta explícitamente una comprobación incompleta.

> Estado: `0.1.0`, temprano. El CLI, los esquemas MCP y el formato del vault pueden cambiar. Las rutas dry-run están probadas; la publicación live requiere tus propias credenciales.

---

## Por qué existe

La mayoría de generadores terminan en “aquí tienes un archivo Lua”. Aquí un addon es un pequeño lanzamiento: investigación previa, clasificación de compatibilidad con Forever, puertas sobre el scaffold, lint de Lua 5.1, zip válido, versionado, publicación vía API de GitHub, reverificación del artefacto y una base de conocimiento enlazada de cada fallo.

| Capa | Dónde | Qué hace |
|---|---|---|
| Núcleo determinista | `core/` | TOC, Lua 5.1, XML, empaquetado, semver, API de GitHub, API de CurseForge, investigación, auditoría, estado de ejecución |
| CLI de pipeline (`waf`) | `pipeline/` | Etapas, puertas, artefactos, comandos para personas y agentes |
| Servidor MCP | `mcp-server/server.mjs` | 23 herramientas stdio: investigación, desarrollo, test, despliegue, documentación, enrutado de modelos |
| Plantilla de addon | `templates/addon/` | TOC 16001, esqueleto Lua, `.pkgmeta`, CI y workflow de release |
| Agentes | `agents/` | Roles, límites de responsabilidad, handoff |
| Skills | `skills/` | Instrucciones paso a paso por etapa |
| Vault de Obsidian | `vault/` (generado) | Grafo enlazado de ejecuciones, addons, releases, diagnósticos y errores de puertas |
| Documentación | `docs/` | Plataforma, pipeline, GitHub Actions, CurseForge, MCP, modelos, ADR |

## Requisitos

- **Node.js 20+** y npm. Es el único requisito obligatorio.
- Opcional: `git` para changelogs/tags locales, Python 3.9+ o `uv` para `addon-auditor`, una instalación local de WoW Forever para smoke tests.
- Dry-run no necesita credenciales. La publicación live usa variables de entorno; ver [Configuración](#configuración).

## Inicio rápido

```bash
git clone https://github.com/<your-login>/wow-forever-addon-factory.git
cd wow-forever-addon-factory
npm install
cp .env.example .env        # opcional; solo para live
```

Crea una ejecución y deja que el pipeline la conduzca:

```bash
# 1. Captura la idea y los criterios de aceptación.
node pipeline/cli.mjs init my-addon \
  --name "MyAddon" \
  --description "A small quality-of-life addon for WoW Forever." \
  --must-have "feature one" \
  --must-have "feature two"

# Se imprime el id, p. ej. 20261127-my-addon.
# 2. Ejecuta todas las etapas. Se detiene en la primera puerta fallida.
node pipeline/cli.mjs run 20261127-my-addon
```

`waf run` se detiene en la primera puerta fallida y muestra el comando para repetir esa etapa. El despliegue es **dry-run por defecto**: nada se crea ni se sube sin `--live`.

El addon generado va a `addons/<AddonName>/` (ignorado por git en este repositorio). Hay un ejemplo completo en [`examples/ForeverHello`](examples/ForeverHello) para inspeccionar la salida esperada sin ejecutar nada.

### Etapas individuales

```bash
waf init       <slug> --name "Title" --description "..." --must-have "..."
waf research   <run-id> --query "cooldown timer" --directory-pages 6
waf analysis   <run-id> [--build --reason "..."]            # --build = decidir crear nuevo
waf develop    <run-id> --owner <gh-user>    # scaffold; --source <dir> para portar
waf test       <run-id> [--strict]
waf version    <run-id> --bump minor --notes "- Added ..."
waf deploy     <run-id> --owner <gh-user> --curse-id 123456 [--live]
waf verify     <run-id>
waf document   <run-id> [--vault ./vault]    # notas enlazadas de Obsidian
waf document   --all                         # reconstruir todo el vault
waf knowledge  "<symptom>" [--limit 20]      # buscar errores conocidos antes de diagnosticar
```

Aquí `waf` significa `node pipeline/cli.mjs`. Instálalo globalmente con `npm link` o usa `npm run waf -- <args>`.

Otros comandos:

```bash
waf list                    # todas las ejecuciones
waf status <run-id>         # resumen de run.json en JSON
waf next <run-id>           # siguiente etapa y comando exacto
waf doctor                  # entorno y credenciales
waf platform                # constantes y reglas de Forever
npm test                    # node:test (32 pruebas)
npm run agents -- matrix    # rol -> provider/model
```

## Pipeline y puertas

| Etapa | Qué ocurre | Puertas clave | Artefacto |
|---|---|---|---|
| **intake** | Idea, must-have, nombre, Interface objetivo | `name`, `feature_spec`, `must_have`, `interface_target` | `run.json`, `spec.json` |
| **research** | API de CurseForge, GitHub Search, catálogos Forever | `sources_attempted`, `candidates_found`, `forever_classified`, `coverage_complete`, `duplicate_screened` | `research.json` |
| **analysis** | Compatibilidad con Forever, cobertura, mantenimiento, licencia | `decision` (adopt/extend/fork/build), `rationale`, `no_existing_addon`, `forever_supported` | `analysis.json` |
| **develop** | Scaffold desde plantilla o copia de fuentes | `toc_present`, `toc_interface` = 16001, `toc_files`, `lua_lint`, `xml_valid` | `develop.json`, addon |
| **test** | Auditoría interna + `addon-auditor` externo si existe; zip | `audit_errors`, `package_build`, `zip_toc`, `zip_interface` | `test.json`, `dist/*.zip` |
| **version** | Semver, `## Version` en todos los TOC, changelog desde git | `semver`, `toc_updated`, `changelog` | `version.json` |
| **deploy** | Repo GitHub + push por HTTPS API, tag/release, subida a CurseForge | `github`, `curseforge`, `tag`, `live_confirmed` | `deploy.json` |
| **verify** | Reverifica zip/TOC, GitHub, CurseForge | `zip_interface`, `zip_installable`, `github_reachable`, `curseforge_tracked` | `verify.json` |
| **document** | Grafo Obsidian: ejecución, addon, release, errores, diagnósticos | `vault_ready`, `notes_written`, `diagnostics_logged`, `errors_indexed`, `links_resolve` | `document.json`, `vault/` |

El estado vive en `runs/<YYYYMMDD>-<slug>/run.json`: estados, intentos, puertas, eventos. Las puertas son comprobaciones ejecutables, no texto en un prompt; una puerta fallida detiene `waf run`.

## Qué genera la plantilla

- TOC `## Interface: 16001`, `## Version`, `## SavedVariables`, y opcionales `## X-Curse-Project-ID` / `## X-Wago-ID`.
- Lua 5.1 con estructura de eventos/utilidades, sin `goto`, `//`, operadores de bits, `loadstring`, `RunScript` ni `require`.
- Lint de Lua 5.1 y validación XML, incluidas reglas de secure templates.
- `tools/validate.py` y `tools/package.py` para local/CI.
- `.pkgmeta`, `LICENSE`, `README.md`, `CHANGELOG.md`.
- `.github/workflows/ci.yml` y `release.yml` (BigWigsMods/packager `v2.7.0`, `-g 1.60.1`).
- Un zip con una sola carpeta raíz y TOC válido de Forever.

## Restricciones de Forever

El núcleo las comprueba; ver [docs/forever-platform.md](docs/forever-platform.md):

- Solo **Lua 5.1**. Sin `goto`, `//`, operadores de bits, `loadstring`, `RunScript`, `require`, `io.*` ni `os.*` peligroso.
- **Secret values**: en combate algunos números no se pueden comparar ni sumar. Comprueba `issecretvalue`; la UI debe sobrevivir a `nil`.
- **Realm ID** puede estar vacío; no crees claves únicas sin fallback.
- **Acciones protegidas** solo con secure templates.
- Ruta de instalación: `World of Warcraft/_forever_/Interface/AddOns/<Addon>`.
- Cliente `1.60.1`, Interface `16001`, game version type id de CurseForge `88568`.

## Servidor MCP

Es un transporte stdio fino sobre las mismas etapas que el CLI. Devuelve JSON y nunca ejecuta código arbitrario.

```bash
node mcp-server/server.mjs   # stderr: "wow-addon-factory MCP server ready (23 tools)"
```

Regístralo en `$DSH_HOME/profiles/<profile>/cordis.patch.yml` (fragmento completo en [docs/mcp-tools.md](docs/mcp-tools.md)):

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

Las herramientas aparecen como `mcp__wow_addon_factory__*` en una sesión nueva. Las operaciones live exigen `dryRun: false` (publicación) o `live: true` **y** `confirmLive: true` (etapas). Lista completa: [docs/mcp-tools.md](docs/mcp-tools.md).

## Vault de Obsidian

`waf document` escribe un grafo enlazado en `./vault` (puedes cambiarlo con `--vault <dir>` o `WAF_VAULT_DIR`):

- **Addon** es el nodo central: ejecuciones, releases, diagnósticos, errores abiertos.
- **Ejecución** enlaza addon, release actual, tabla de errores de puertas y diagnósticos.
- **Release** enlaza addon, ejecución, release anterior/siguiente y los errores/diagnósticos de esa versión.
- **Error** acumula apariciones y enlaza addon, release y diagnóstico.
- **Diagnóstico** describe un intento de etapa y empieza con `## Связи` (enlaces).

Los bloques generados están entre `<!-- waf:start -->` / `<!-- waf:end -->`; lo que escribas fuera se conserva al regenerar. `waf document --all` reconstruye todas las ejecuciones tras actualizar la fábrica/plantilla. Más: [docs/obsidian.md](docs/obsidian.md).

## Roles de agente y modelos

Ocho roles: `orchestrator`, `researcher`, `analyst`, `developer`, `tester`, `release-manager`, `deployer`, `documentarian`. Límites y handoff en [docs/agent-roles.md](docs/agent-roles.md).

El enrutado está en [`config/agent-models.json`](config/agent-models.json): DeepSeek en la nube para contexto largo y análisis, modelos Ollama locales para roles mecánicos, con fallbacks declarados. Comprueba con:

```bash
npm run agents -- matrix
node core/agent-models.mjs check --ollama
```

La ruta local es opcional. Sin Ollama, usa modelos en la nube en la configuración o el CLI sin lanzar agentes.

## Configuración

Copia `.env.example` a `.env` y rellena solo lo necesario:

| Variable | Uso |
|---|---|
| `GITHUB_TOKEN` | PAT de GitHub con permisos de creación de repos y contents (publicación live) |
| `GITHUB_OWNER` | Login/owner por defecto para los addons publicados |
| `CURSEFORGE_API_KEY` | Clave de solo lectura de CurseForge Core API (investigación/verificación) |
| `CF_API_TOKEN` | Token de autor de CurseForge para subir (no es la API key) |
| `CURSEFORGE_PROJECT_ID` | Id numérico de proyecto por defecto |
| `WAGO_API_TOKEN` / `WAGO_PROJECT_ID` | Publicación opcional en Wago Addons |
| `WOW_FOREVER_PATH` | Instalación local opcional de WoW Forever para smoke tests |
| `WAF_VAULT_DIR` | Directorio de vault por defecto opcional |

Los secretos se leen solo del entorno del proceso; los esquemas MCP nunca aceptan tokens como argumentos. `.env` está ignorado por git. No pegues tokens en issues, commits o logs.

## Modelo de seguridad

- **Dry-run por defecto.** `waf deploy` y las herramientas de publicación MCP no hacen nada destructivo sin `--live` / `dryRun: false`.
- **Live exige confirmación explícita.** Las etapas requieren `live: true` y `confirmLive: true`.
- **El primer archivo de CurseForge es manual.** El proyecto solo pasa moderación tras subir el primero desde el panel. Usa `--first-upload-manual` y luego `--manual-upload-confirmed`.
- **Un owner por etapa.** El tester no edita código, el developer no firma su release, el deployer no aprueba su deploy.
- **Redacción.** Los mensajes de error pasan por un limpiador de tokens. No registres todo el entorno.

## Pruebas y CI

```bash
npm test          # node:test, 23 pruebas, sin red
npm run test:ci   # misma suite para CI
```

Cubre TOC, Lua/XML, semver, changelog, empaquetado, fusión de investigación, grafo del vault (incluidos enlaces rotos), enrutado de agentes y registro de herramientas MCP. Usa directorios temporales; la única fixture es [`examples/ForeverHello`](examples/ForeverHello). GitHub Actions ejecuta la suite en Node 20 y 22 mediante [`.github/workflows/ci.yml`](.github/workflows/ci.yml).

## Estructura del repositorio

```
wow-addon-factory/
  core/             # núcleo determinista (ESM, sin build)
  pipeline/         # CLI y etapas
  mcp-server/       # servidor MCP stdio
  templates/addon/  # plantilla de addon
  examples/         # addon de ejemplo generado
  addons/           # tus addons generados (git-ignored)
  runs/             # estado y artefactos (git-ignored)
  vault/            # base de conocimiento Obsidian (git-ignored)
  agents/           # instrucciones de roles
  skills/           # skills de agentes
  docs/             # documentación y ADR
  test/             # node:test + entrada de smoke MCP
```

## Documentación

- [Arquitectura](docs/architecture.md)
- [Pipeline y puertas](docs/pipeline.md)
- [Plataforma WoW Forever](docs/forever-platform.md)
- [Herramientas MCP](docs/mcp-tools.md)
- [GitHub Actions](docs/github-actions.md)
- [CurseForge](docs/curseforge.md)
- [Agentes y handoff](docs/agent-roles.md)
- [Vault de Obsidian](docs/obsidian.md)
- [Enrutado de modelos](docs/model-routing.md)
- [ADR](docs/adr/)

## Limitaciones conocidas

- `addon-auditor` es opcional. Sin él se usa la auditoría fallback y se registra en `test.json`.
- La publicación live en GitHub/CurseForge requiere tus tokens y un project id real; en un clon nuevo se prueba el dry-run.
- CurseForge sin API key devuelve 0 candidatos y marca la fuente como `blocked`, no una lista vacía silenciosa.
- Algunos entornos prohíben procesos hijos. La publicación usa la Git Data API por HTTPS; `git` local solo hace falta para changelog/tags y degrada de forma segura.

## Contribuir

Issues y pull requests son bienvenidos. Lee [CONTRIBUTING.md](CONTRIBUTING.md) y [SECURITY.md](SECURITY.md). No subas addons generados, estado de ejecuciones, contenido del vault ni credenciales.

## Licencia

MIT. Ver [LICENSE](LICENSE). La plantilla y los skills pueden usarse en tus addons; conserva la atribución al hacer fork de addons ajenos.
