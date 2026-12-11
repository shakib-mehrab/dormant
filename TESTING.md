# Testing Dormant on your own projects

This takes about 10 minutes. Nothing is deleted until you click **Sleep** (or add `--yes` in the terminal), and everything Dormant removes can be reinstalled.

In the steps below, replace:
- `<dormant>`: the folder where you cloned this repo
- `<projects>`: the folder that holds your projects
- `<test-project>`: one project to try it on. Pick one with a lockfile (`pnpm-lock.yaml`, `package-lock.json`, ...) that you can reinstall quickly and that has no unsaved git work.

Build the extension and CLI first:
```sh
cd <dormant>
pnpm install
pnpm package:vscode
```
This creates `<dormant>/dormant.vsix` and `<dormant>/packages/cli/dist/dormant.js`.

---

## Part A: VS Code (GUI)

### 1. Install the extension
1. Open VS Code → **Extensions** (`Ctrl+Shift+X`).
2. Click the **`...`** at the top of the Extensions panel → **Install from VSIX...**
3. Pick `<dormant>/dormant.vsix` → **Install**.
4. If VS Code asks, click **Reload**.

Terminal backup:
```sh
code --install-extension "<dormant>/dormant.vsix"
```

### 2. Point it at your projects
1. Open the **Explorer** (`Ctrl+Shift+E`). At the bottom there's a new section, **DORMANT PROJECTS**. Drag it up or collapse other sections if it's too small.
2. Click **Choose projects folder** → pick `<projects>`.
3. Wait a few seconds for the scan. You'll see your projects with **size · time since last change**.
4. **Hover** a project to see what it contains, its git state, and what would be removed or kept.

✅ Check: the sizes look sensible, and projects you work on daily show a short age like `today` or `3d`.

### 3. Put one project to sleep
1. Hover `<test-project>` → click the **pause** icon (Put to Sleep).
2. Read the confirmation: it lists exactly which folders go and the command that brings them back. Click **Sleep**.
3. The item now shows **asleep**.

✅ Check: in your file manager, the project's `node_modules` (or `.venv`, ...) is gone and a `.dormant.json` file is there.

### 4. Wake it up the normal way: by opening it
1. Hover the sleeping project → click the **window** icon (Open in New Window).
2. In the new window a popup appears: *"<test-project> is asleep... Wake up?"* Click **Wake up**.
3. The terminal panel shows the install command running (e.g. `pnpm install --frozen-lockfile`), then *"... is awake"*.
4. Run the project as usual, e.g. **NPM Scripts** → `dev` ▶.

✅ Check: the project runs exactly as before, and `.dormant.json` is gone.

(You can also wake from the list: hover → **play** icon.)

### 5. Try "Sleep Idle Projects"
1. Click the **pause** icon in the **DORMANT PROJECTS** title bar.
2. It lists every project idle for more than 30 days, and the ones skipped because of unsaved git work.
3. Click **Sleep** if you agree, or **Cancel** to just look.

### 6. Settings
`Ctrl+,` → search **dormant**:
- **Idle Days**: how old a project must be to count as idle (default 30)
- **Include Build Output**: also remove `dist`/`build`/`out` (off by default, because they can hold release builds or rendered media)
- **Allow Dirty**: also sleep projects with uncommitted changes (off by default)

---

## Part B: Terminal (backup)

Until it's published, run the CLI with its full path:

```sh
node "<dormant>/packages/cli/dist/dormant.js" scan "<projects>"
```
```sh
node "<dormant>/packages/cli/dist/dormant.js" sleep "<projects>"
```
The line above is a **dry run** that only shows what would happen. To do it for real, add `--yes`:
```sh
node "<dormant>/packages/cli/dist/dormant.js" sleep "<projects>/<test-project>" --yes
```
```sh
node "<dormant>/packages/cli/dist/dormant.js" wake "<projects>/<test-project>"
```

Useful options: `--idle 2w`, `--include-build-output`, `--allow-dirty`, `--json`, `scan --all`.

---

## What to expect (not bugs)

- **pnpm projects free less than their size.** Their `node_modules` files are hard links into the shared pnpm store, so deleting them frees little. The scan shows both numbers: **REMOVABLE** (folder size) and **FREES** (real space back). The big wins are npm projects, Python venvs, `.next` caches and Gradle caches.
- **Projects with uncommitted changes, unpushed commits or a never-pushed branch are skipped** by "Sleep Idle Projects". Sleeping one by hand asks you to confirm.
- **Projects that only have `dist/`** don't show as removable unless you turn on *Include Build Output*.
- **Last change "today"** right after you run an install in a project, because the lockfile counts as a change.

## If something goes wrong

- **Wake fails** (for example, no internet): the project stays asleep and `.dormant.json` stays, so fix the problem and click **Wake Up** again. You can also run the install yourself and delete `.dormant.json`.
- **Remove the extension:** Extensions → Dormant → **Uninstall**.
- Please report anything odd (a wrong size, a folder that should or shouldn't be removed, a confusing message) as an issue.
