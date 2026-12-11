# Dormant

**Put idle projects to sleep to free disk space. Wake them up when you open them again.**

If you keep many projects on a small SSD, most of the space goes to things you can rebuild:
`node_modules`, Python virtual environments, `.next`, `.gradle`, `__pycache__` and so on.
Tools like npkill or kondo delete those folders, but then you have to remember how to bring each project back.

Dormant closes the loop:

1. **Scan**: find every project in a folder, what it can free, how long it's been idle, and whether it has unsaved git work.
2. **Sleep**: remove only rebuildable folders from idle projects, and leave a small `.dormant.json` note saying how to restore them.
3. **Wake**: one command (or one click in VS Code) runs the right install command, for example `pnpm install --frozen-lockfile`, `npm ci` or `uv sync`.

## Safety rules

- **Never touches source code, `.env` files or git history.** Only known, rebuildable folders are removed.
- **Dependencies are removed only when a lockfile can restore them exactly.** Without `pnpm-lock.yaml`, `package-lock.json`, `yarn.lock`, `bun.lock`, `requirements.txt`, `uv.lock` or `poetry.lock`, `node_modules`/`.venv` are kept.
- **Build output is kept by default.** `dist/`, `build/`, `out/` and `bin/` sometimes hold release builds or rendered videos, so they're only removed with `--include-build-output`.
- **Projects with uncommitted or unpushed work are skipped** unless you pass `--allow-dirty`. That covers changes not committed, commits not pushed, and branches never pushed.
- **`sleep` is a dry run until you add `--yes`.**
- The note is written *before* anything is deleted, so an interrupted run can still be woken up. The note is added to `.git/info/exclude`, so it never shows up as a change.

## What it recognizes

| Project type | Detected by | Removed (default) | Restored with |
|---|---|---|---|
| Node (pnpm, npm, yarn, bun), including workspaces | `package.json` + lockfile | `node_modules`, `.next`, `.nuxt`, `.svelte-kit`, `.turbo`, `.open-next`, `.wrangler`, `.parcel-cache`, `.angular`, `.vite`, `coverage` | `pnpm install --frozen-lockfile`, `npm ci`, `yarn install --frozen-lockfile` / `--immutable`, `bun install --frozen-lockfile` |
| Python | `requirements.txt`, `pyproject.toml`, `uv.lock`, ... | any virtual env (any folder with `pyvenv.cfg`), `__pycache__`, `.pytest_cache`, `.mypy_cache`, `.ruff_cache` | `uv sync`, `poetry install`, or a fresh venv + `pip install -r requirements.txt` (same Python minor version when `uv` is available) |
| Gradle / Android | `settings.gradle(.kts)`, `build.gradle(.kts)` | `.gradle`, `.kotlin`, `.cxx` | next build |
| .NET | `*.sln`, `*.csproj` | `obj` | next build |
| Rust | `Cargo.toml` | `target` | next build |

Opt-in with `--include-build-output`: `dist`, `build`, `out`, `.output`, Gradle `build`, .NET `bin`.

**About pnpm:** files in a pnpm project's `node_modules` are hard links into the shared store, so deleting them frees little disk space. Dormant reports this honestly: **REMOVABLE** is the folder size, **FREES** is what you actually get back.

## CLI

Requires Node.js 20+.

```sh
dormant scan  [folder]                 # table of projects, sizes, idle time, git state
dormant sleep [folder] [--idle 30d]    # dry run: what would be removed
dormant sleep [folder] --yes           # do it
dormant sleep <project-folder> --yes   # one project, regardless of idle time
dormant wake  [project-folder]         # reinstall and remove the note
dormant wake  [folder] --all           # wake everything asleep under a folder
```

Options: `--idle <30d|6w|3m|1y>`, `--include-build-output`, `--allow-dirty`, `--depth <n>`, `--json`, `--no-git` (scan), `--dry-run` (wake).

## VS Code extension

- **Dormant Projects** view in the Explorer: every project with its removable size and idle time, plus a sleep or wake button on each one.
- **Sleep Idle Projects** button: puts every project idle longer than `dormant.idleDays` to sleep, after a confirmation that lists exactly what goes.
- **Opening a sleeping project** shows a popup: *"… is asleep. Wake up?"* The reinstall runs in the terminal panel, so you can watch it.

Settings: `dormant.roots`, `dormant.idleDays` (30), `dormant.includeBuildOutput` (false), `dormant.allowDirty` (false), `dormant.scanDepth` (6), `dormant.promptOnOpen` (true).

## Development

```sh
pnpm install
pnpm check            # typecheck + tests + build
pnpm package:vscode   # builds dormant.vsix in the repo root
node packages/cli/dist/dormant.js scan <folder>
```

Layout: `packages/core` holds all logic (no dependencies). `packages/cli` and `packages/vscode` are thin front ends, each bundled with esbuild into one file.
Tests run on Node's built-in test runner with native TypeScript support (Node 22.18+).

## Roadmap

- Weekly automatic sleep (Windows Task Scheduler / cron helper)
- Status bar indicator and per-project "keep awake" pin
- More ecosystems: Go, PHP/Composer (`vendor`), Flutter (`.dart_tool`, `build`)
- Publish: `dormant-cli` on npm, extension on the VS Code Marketplace and Open VSX

## License

MIT
