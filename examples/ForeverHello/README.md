# Forever Hello

A tiny Forever addon that proves the pipeline works and greets the player.

Built for **World of Warcraft: Forever** — client `1.60.1`, TOC `## Interface: 16001`, game type `camelot`, project ID `18`.

## Install

1. Close the game.
2. Copy the `ForeverHello` folder into:

   ```
   World of Warcraft\_forever_\Interface\AddOns\ForeverHello
   ```

3. Start the game and enable the addon in the AddOns list.

The CurseForge/App installer places it in the same `_forever_` folder. Do not install the Retail build into `_retail_`.

## Commands

| Command | What it does |
| --- | --- |
| `/ForeverHello` | Show version and help |
| `/ForeverHello debug` | Toggle debug output |
| `/ForeverHello reset` | Reset saved settings |

## Development

Requirements: Lua 5.1, Python 3.11+ (validation only), Git.

```bash
python tools/validate.py     # TOC + file + Lua 5.1 sanity checks
python tools/package.py      # build dist/ForeverHello-<version>.zip
```

The pipeline that generated this repository lives in `wow-addon-factory`; it also runs an independent audit (`addon-auditor`, profile `forever`) before release.

## Release

Every release is a Git tag pushed to `main`:

```bash
git tag 1.2.0
git push origin 1.2.0
```

`.github/workflows/release.yml` runs `BigWigsMods/packager@v2.7.0` with `-g 1.60.1`, which:

- builds the zip from the tag,
- creates the GitHub release,
- uploads to CurseForge (requires `CF_API_TOKEN` secret and `## X-Curse-Project-ID` in the TOC),
- uploads to Wago (optional, `WAGO_API_TOKEN` + `## X-Wago-ID`).

**The first CurseForge upload must be done manually** in the CurseForge dashboard: a project only becomes visible after its first file is uploaded and reviewed. After that, tags deploy automatically.

## Forever-specific notes

- Lua is **5.1** — no `goto`, no `//`, no bitwise operators.
- Combat values can be **secret**: never compare or do arithmetic on them; use `issecretvalue()`.
- Realm functions can return an empty string on Forever; use a fallback key.
- The addon targets the Mainline API family, not the Classic Era 1.12 API.

See [`docs/FOREVER.md`](docs/FOREVER.md) for the platform checklist.

## License

MIT — see [LICENSE](LICENSE).
