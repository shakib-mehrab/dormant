<p align="center">
  <img src="packages/vscode/images/icon.png" width="112" alt="Dormant logo">
</p>

<h1 align="center">Dormant</h1>

<p align="center">
  <b>Put idle projects to sleep to free disk space. Wake them up with one click when you open them again.</b><br>
  CLI + VS Code extension · Node, Python, Gradle/Android, .NET, Rust · MIT
</p>

---

## Why

If you keep many projects on a small SSD, most of the space isn't your code. It's things you can rebuild: `node_modules`, Python virtual environments, `.next`, `.turbo`, `.gradle`, `__pycache__`, `obj/`.

Tools like [npkill](https://github.com/voidcosmos/npkill) and [kondo](https://github.com/tbillington/kondo) delete those folders. Then *you* have to remember, project by project, how to bring them back: which package manager, which lockfile, which Python version.

**Dormant closes the loop:**

| Step | What happens |
|---|---|
| **Scan** | Finds every project in a folder, how much it can free, how long it's been idle, and whether it has unsaved git work. |
| **Sleep** | Removes only rebuildable folders from idle projects, and leaves a small `.dormant.json` note that records how to restore them. |
| **Wake** | One command, or one click in VS Code, runs the right install for that project (`pnpm install --frozen-lockfile`, `npm ci`, `uv sync`, ...). When you open a sleeping project in VS Code, it offers to do this for you. |

---

## Contents

- [Quick start](#quick-start)
- [Install](#install)
- [Using the CLI](#using-the-cli)
- [Using the VS Code extension](#using-the-vs-code-extension)
- [How it works](#how-it-works)
- [Safety rules](#safety-rules)
- [Supported project types](#supported-project-types)
- [Try it safely on a demo project](#try-it-safely-on-a-demo-project)
- [Running the tests](#running-the-tests)
- [Project structure](#project-structure)
- [Contributing](#contributing)
- [Roadmap](#roadmap)

---

## Quick start

```sh
git clone https://github.com/shakib-mehrab/dormant.git
cd dormant
pnpm install
pnpm build

# See what your projects folder holds (read-only)
node packages/cli/dist/dormant.js scan ~/projects

# Dry run: what would be put to sleep (nothing is deleted)
node packages/cli/dist/dormant.js sleep ~/projects

# Do it
node packages/cli/dist/dormant.js sleep ~/projects --yes

# Bring one project back
node packages/cli/dist/dormant.js wake ~/projects/my-app
```

---

## Install

### Requirements

- **Node.js 22.18 or newer** to build and test (Node 20+ is enough to *run* the built CLI)
- **pnpm**: `npm install -g pnpm` or see [pnpm.io/installation](https://pnpm.io/installation)
- **git** (optional): Dormant uses it to avoid touching projects with unsaved work
- **VS Code 1.90+** for the extension

### Build from source

```sh
git clone https://github.com/shakib-mehrab/dormant.git
cd dormant
pnpm install
pnpm check            # type check + tests + build
pnpm package:vscode   # also creates dormant.vsix in the repo root
```

The build produces:

| File | What it is |
|---|---|
| `packages/cli/dist/dormant.js` | The CLI: one self-contained file, no dependencies |
| `dormant.vsix` | The VS Code extension package |

### Install the VS Code extension

Use `dormant.vsix` from the [latest release](https://github.com/shakib-mehrab/dormant/releases/latest), or the one you built.

1. VS Code → **Extensions** (`Ctrl+Shift+X` / `Cmd+Shift+X`)
2. Click **`...`** at the top of the panel → **Install from VSIX...**
3. Pick `dormant.vsix` and reload if VS Code asks.

Or from a terminal:
```sh
code --install-extension dormant.vsix
```

### Make the CLI available as `dormant` (optional)

```sh
cd packages/cli
pnpm link --global
dormant --help
```

If pnpm says it has no global bin directory, run `pnpm setup` once and open a new terminal. If you prefer not to link it, run `node <repo>/packages/cli/dist/dormant.js` anywhere instead of `dormant`.

---

## Using the CLI

```text
dormant scan  [folder]            List projects and how much space they can free
dormant sleep [folder|project]    Remove rebuildable folders from idle projects (dry run unless --yes)
dormant wake  [project]           Reinstall what was removed, so the project runs again
```

### `dormant scan`

```text
$ dormant scan ~/projects
PROJECT              TYPE         ACTIVE  REMOVABLE    FREES  GIT         STATE
shop-frontend        node/npm       4mo     612 MB   612 MB  ok
ml-experiments       python/pip     9mo     1.1 GB   1.1 GB  no git
blog                 node/pnpm      12d     310 MB   4.2 MB  2 changed
android-app          gradle         2mo      48 MB    48 MB  ok
old-landing-page     node/npm       1y      205 MB   205 MB  asleep

5 of 23 projects shown. Removable 2.3 GB, frees 2.0 GB on disk.
```

| Column | Meaning |
|---|---|
| **ACTIVE** | Time since the last change: the newest source file or the last git commit, whichever is later |
| **REMOVABLE** | Size of the folders Dormant would remove with default settings |
| **FREES** | Disk space you really get back. Files hard-linked elsewhere (like the pnpm store) don't count |
| **GIT** | `ok` = clean and pushed · `N changed` · `N unpushed` · `not pushed` (branch never pushed) · `no git` |
| **STATE** | `asleep` = sleeping · `awake*` = has a note, but was reinstalled manually |

Options: `--all` (list every project), `--depth <n>` (default 6), `--no-git` (faster), `--json`.

### `dormant sleep`

```sh
dormant sleep ~/projects                          # dry run, projects idle 30+ days
dormant sleep ~/projects --idle 3m --yes          # idle 3+ months, really delete
dormant sleep ~/projects/my-app --yes             # one project, regardless of idle time
dormant sleep ~/projects --include-build-output   # also dist/, build/, out/, bin/
dormant sleep ~/projects --allow-dirty            # also projects with unsaved git work
```

`--idle` accepts `12h`, `30d`, `6w`, `3m`, `1y`, or a plain number of days.

When you pass a **project folder**, Dormant skips the idle check, because you picked it yourself. When you pass a **folder of projects**, only idle ones are chosen.

### `dormant wake`

```sh
dormant wake ~/projects/my-app            # reinstall one project
dormant wake ~/projects --all             # wake everything asleep under a folder
dormant wake ~/projects/my-app --dry-run  # show the commands only
```

Before running anything, `wake` checks that the needed tools (pnpm, npm, uv, ...) are installed. If a step fails, the project **stays asleep** and the note is kept, so you can fix the problem and run `wake` again.

---

## Using the VS Code extension

1. Open the **Explorer**. There's a new **DORMANT PROJECTS** section at the bottom.
2. Click **Choose projects folder** and pick the folder that holds your projects. You can add several.
3. Each project shows **removable size · time since last change**. Idle ones get a clock icon, and sleeping ones a pause icon. Hover a project for details: its folders, git state, and what would be removed or kept.

| Action | How |
|---|---|
| Put one project to sleep | Hover it → **pause** icon → confirm |
| Put every idle project to sleep | **pause** icon in the section title bar → confirm |
| Wake a project | Hover it → **play** icon. Or just **open the project**: a popup asks *"... is asleep. Wake up?"* |
| Open a project | Hover it → **window** icon |

Every action shows a confirmation that lists exactly what will be removed. Wake-ups run in the terminal panel, so you can watch the install.

### Settings

| Setting | Default | Meaning |
|---|---|---|
| `dormant.roots` | `[]` | Folders that contain your projects |
| `dormant.idleDays` | `30` | Idle = no changes for this many days |
| `dormant.includeBuildOutput` | `false` | Also remove `dist`, `build`, `out`, `bin` |
| `dormant.allowDirty` | `false` | Also sleep idle projects with unsaved git work |
| `dormant.scanDepth` | `6` | Folder levels to search |
| `dormant.promptOnOpen` | `true` | Offer to wake a sleeping project when it opens |

---

## How it works

### 1. Finding projects

Dormant walks the folder (up to `--depth` levels, default 6) and treats a folder as a project when it contains a marker file:

| Marker | Project type |
|---|---|
| `package.json` | Node |
| `pyproject.toml`, `requirements.txt`, `setup.py`, `Pipfile`, `uv.lock` | Python |
| `settings.gradle(.kts)`, `build.gradle(.kts)` | Gradle / Android |
| `*.sln`, `*.csproj`, `*.fsproj` | .NET |
| `Cargo.toml` | Rust |

**Nested folders** are handled like this:
- **Workspaces count as one project.** A pnpm workspace (`pnpm-workspace.yaml` with `packages:`), an npm/yarn workspace (`"workspaces"` in `package.json`), Gradle modules, .NET projects in a solution and Cargo workspace members are all part of their parent. Their `node_modules` and caches are listed under it, and one install command restores them all.
- **Anything else nested is its own project.** For example, a `functions/` folder with its own `package.json` and lockfile inside a website.
- It never walks into `.git`, `node_modules` or virtual environments, so scanning stays fast.

### 2. Finding what can be removed

Inside each project, Dormant looks for known folders and puts each one in a category:

| Category | Examples | Removed by default? | Comes back by |
|---|---|---|---|
| **dependencies** | `node_modules`, virtual environments | Yes, *if a lockfile can restore them exactly* | the install command in the note |
| **cache** | `.next`, `.turbo`, `.gradle`, `__pycache__`, `obj`, `target` | Yes | the next dev/build run |
| **build-output** | `dist`, `build`, `out`, `bin` | **No** (opt-in) | the next build |

Build output is opt-in because these folders sometimes hold things people keep on purpose: a signed release APK, ProGuard mapping files, a rendered video.

Virtual environments are found by their `pyvenv.cfg` file, so any name works (`.venv`, `venv`, `env`, `my-project-env`, ...).

### 3. Measuring honestly

Each folder's size is measured file by file, without following symlinks or junctions. Files with more than one hard link (`nlink > 1`) are counted in **REMOVABLE** but not in **FREES**, because deleting one link doesn't free the data.

This matters for **pnpm**: its `node_modules` is mostly hard links into a shared store. A 400 MB `node_modules` may free only a few MB, and Dormant tells you that instead of overstating it.

### 4. Deciding what's idle

A project's **last activity** is the later of:
- the newest modification time of its source files (rebuildable folders are ignored)
- its last git commit (`git log -1 -- .`)

`sleep` picks projects whose last activity is older than `--idle` (default 30 days).

### 5. Git checks

For each project, Dormant runs `git status --porcelain=v2 --branch -- .`, limited to the project's folder even inside a bigger repo. It **skips** the project if it has:
- uncommitted or untracked changes,
- commits that aren't pushed, or
- a branch that was never pushed to any remote.

Removing `node_modules` never loses work. But a project with unsaved changes is probably still in progress, so it's left alone unless you pass `--allow-dirty` or confirm in VS Code.

Git runs with `core.fsmonitor=false`, and Dormant doesn't override `safe.directory`. If git refuses a folder because another user owns it, Dormant reports that and skips the project.

### 6. Sleeping

For each chosen project, Dormant:
1. **Writes `.dormant.json` first**, so even an interrupted run can be woken up:
   ```json
   {
     "tool": "dormant",
     "version": 1,
     "sleptAt": "2026-12-11T13:06:03.530Z",
     "removed": [
       { "relPath": "node_modules", "kind": "node_modules", "category": "dependencies", "bytes": 53493559 },
       { "relPath": ".next", "kind": "framework cache", "category": "cache", "bytes": 104857600 }
     ],
     "restore": [{ "cwd": ".", "command": "pnpm install --frozen-lockfile" }],
     "freedBytes": 105094442
   }
   ```
2. Adds `.dormant.json` to the repo's local `.git/info/exclude`, so it never shows up as a change and is never committed.
3. Deletes the folders.

### 7. Waking

`wake` reads the note and runs each `restore` step in the project folder:

| Lockfile | Command |
|---|---|
| `pnpm-lock.yaml` | `pnpm install --frozen-lockfile` |
| `package-lock.json` / `npm-shrinkwrap.json` | `npm ci` |
| `yarn.lock` | `yarn install --frozen-lockfile` (Yarn 1) · `yarn install --immutable` (Yarn 2+) |
| `bun.lock` / `bun.lockb` | `bun install --frozen-lockfile` |
| `uv.lock` (venv in `.venv`) | `uv sync` |
| `poetry.lock` (venv in `.venv`) | `poetry install` |
| `requirements.txt` | `uv venv <env> --python <same version>` + `uv pip install -r requirements.txt`; without uv: `python -m venv <env>` + `python -m pip --python <env> install -r requirements.txt` |

The frozen/immutable flags guarantee you get **exactly the versions you had**. Only when every step succeeds is the note deleted. In VS Code, the steps run as tasks in the terminal panel.

---

## Safety rules

- **Never touches source code, `.env` files or git history.** Only the known folders listed above.
- **Dependencies are removed only when a lockfile can restore them exactly.** No lockfile, no removal.
- **Build output is kept unless you opt in.**
- **Projects with unsaved git work are skipped** unless you opt in.
- **The CLI is a dry run until `--yes`.** The extension always asks for confirmation.
- **The note is written before deleting, and kept until a wake succeeds.**

---

## Supported project types

| Type | Removed by default | Opt-in (`--include-build-output`) | Restored by |
|---|---|---|---|
| Node: pnpm, npm, yarn, bun, workspaces | `node_modules`, `.next`, `.nuxt`, `.svelte-kit`, `.turbo`, `.open-next`, `.wrangler`, `.parcel-cache`, `.angular`, `.docusaurus`, `.vite`, `coverage`, `.nyc_output` | `dist`, `build`, `out`, `.output`, `storybook-static` | install command |
| Python: uv, poetry, pip | virtual environments, `__pycache__`, `.pytest_cache`, `.mypy_cache`, `.ruff_cache`, `.tox` | `dist`, `build` | install command |
| Gradle / Android | `.gradle`, `.kotlin`, `.cxx` | `build` (every module) | next build |
| .NET | `obj` | `bin` | next build |
| Rust | `target` | none | next build |

---

## Try it safely on a demo project

You don't need to point Dormant at real projects to see it work:

```sh
mkdir -p /tmp/dormant-demo/my-app && cd /tmp/dormant-demo/my-app
npm init -y
npm install left-pad          # creates node_modules + package-lock.json

DORMANT="node <repo>/packages/cli/dist/dormant.js"
$DORMANT scan /tmp/dormant-demo                 # shows my-app and its node_modules
$DORMANT sleep /tmp/dormant-demo/my-app --yes   # removes node_modules, writes .dormant.json
cat .dormant.json
$DORMANT wake /tmp/dormant-demo/my-app          # runs npm ci, deletes the note
ls node_modules                                 # back again
```

On Windows PowerShell, use a folder like `$env:TEMP\dormant-demo` and replace `$DORMANT` with the full `node ...\dormant.js` command.

---

## Running the tests

```sh
pnpm test        # unit and integration tests (Node's built-in test runner)
pnpm typecheck   # TypeScript, strict mode
pnpm check       # both, plus the build
```

The tests create throwaway projects in your system temp folder and remove them afterwards. They cover:

- detecting pnpm/npm projects, caches and build output; `build/` deeper in the source tree is never matched
- keeping `node_modules` when there's no lockfile
- pnpm workspaces as one project vs. nested independent projects, including a `pnpm-workspace.yaml` that only holds settings
- Python virtual environments with custom names, and `__pycache__` at any depth
- Gradle modules, with build output kept by default
- the idle filter
- the full sleep → note → wake cycle, including a failed wake that keeps the project asleep
- the git checks (uncommitted, never pushed, `--allow-dirty`) and that the note never shows up in `git status` (skipped if git isn't installed)

Tests run TypeScript directly through Node's built-in type stripping, so there's no compile step. That's why Node 22.18+ is required for development.

---

## Project structure

```text
dormant/
├─ packages/
│  ├─ core/            all logic, no dependencies
│  │  ├─ src/
│  │  │  ├─ scan.ts      walk folders, find projects and their removable folders
│  │  │  ├─ detect.ts    project markers, lockfiles, folder rules, restore commands
│  │  │  ├─ sleep.ts     plan (pure) and execute
│  │  │  ├─ wake.ts      run restore steps
│  │  │  ├─ git.ts       read-only git status, exclude file
│  │  │  ├─ manifest.ts  .dormant.json read/write/merge
│  │  │  └─ util.ts      sizes, durations, PATH lookup
│  │  └─ test/core.test.ts
│  ├─ cli/             `dormant` command (bundled into one file)
│  └─ vscode/          VS Code extension (tree view, prompts, tasks)
├─ assets/icon.svg     logo source (`pnpm icon` renders the PNG)
└─ scripts/            build and icon scripts
```

`core` is plain TypeScript with only `node:` imports. `cli` and `vscode` are thin front ends, each bundled with esbuild into a single file.

---

## Contributing

Issues and pull requests are welcome, especially for:
- new ecosystems (a rule in `detect.ts` plus a test)
- reports of a folder that should or shouldn't be removed

Before opening a PR, run `pnpm check`.

## Roadmap

- Weekly automatic sleep (Task Scheduler / cron helper)
- "Keep awake" pin per project and a status bar indicator
- More ecosystems: Go, PHP/Composer (`vendor`), Flutter (`.dart_tool`)
- Publish the CLI on npm and the extension on the VS Code Marketplace and Open VSX

## License

[MIT](LICENSE)
