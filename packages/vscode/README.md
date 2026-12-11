# Dormant: Sleep Idle Projects

Free disk space by putting idle projects to sleep, and wake them up with one click when you open them again.

- **Dormant Projects** view in the Explorer: every project under your projects folder with its removable size (`node_modules`, `.venv`, `.next`, `.gradle`, `__pycache__`, ...) and how long it's been idle.
- **Put to Sleep / Wake Up** buttons on each project, and **Sleep Idle Projects** for everything idle longer than `dormant.idleDays`.
- **Open a sleeping project** and Dormant offers to reinstall its dependencies (`pnpm install --frozen-lockfile`, `npm ci`, `uv sync`, ...). The reinstall runs in the terminal panel.

## Safety

- Only rebuildable folders are removed. Never source code, `.env` files or git history.
- Dependencies are removed only when a lockfile can restore them exactly.
- Build output (`dist`, `build`, `out`, `bin`) is kept unless `dormant.includeBuildOutput` is on.
- Projects with uncommitted or unpushed git work are skipped unless you confirm or turn on `dormant.allowDirty`.
- Every action asks for confirmation first and lists exactly what will be removed.

## Settings

| Setting | Default | Meaning |
|---|---|---|
| `dormant.roots` | `[]` | Folders that contain your projects |
| `dormant.idleDays` | `30` | Idle = no changes for this many days |
| `dormant.includeBuildOutput` | `false` | Also remove `dist`, `build`, `out`, `bin` |
| `dormant.allowDirty` | `false` | Also sleep projects with unsaved git work |
| `dormant.scanDepth` | `6` | Folder levels to search |
| `dormant.promptOnOpen` | `true` | Offer to wake a sleeping project when it opens |

A command-line version is included in the same project (`dormant scan`, `dormant sleep`, `dormant wake`).
