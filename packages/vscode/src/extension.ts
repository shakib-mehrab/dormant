import path from 'node:path';
import * as vscode from 'vscode';
import {
  DAY_MS,
  executeSleep,
  formatAge,
  formatBytes,
  missingTools,
  planSleep,
  readManifest,
  removeManifest,
  scan,
  type GitInfo,
  type Project,
  type RestoreStep,
  type SleepOptions,
} from '../../core/src/index.ts';

type TreeNode = { type: 'root'; root: string } | { type: 'project'; project: Project; root: string };

function settings() {
  const c = vscode.workspace.getConfiguration('dormant');
  return {
    roots: c.get<string[]>('roots', []),
    idleDays: c.get<number>('idleDays', 30),
    includeBuildOutput: c.get<boolean>('includeBuildOutput', false),
    allowDirty: c.get<boolean>('allowDirty', false),
    scanDepth: c.get<number>('scanDepth', 6),
    promptOnOpen: c.get<boolean>('promptOnOpen', true),
  };
}

function sleepOptions(extra: Partial<SleepOptions> = {}): SleepOptions {
  const s = settings();
  return { idleMs: s.idleDays * DAY_MS, includeBuildOutput: s.includeBuildOutput, allowDirty: s.allowDirty, ...extra };
}

/** What sleeping this project right now would free (explicit, ignoring git), using the current settings. */
function removable(p: Project): { bytes: number; frees: number } {
  const item = planSleep([p], sleepOptions({ explicit: true, allowDirty: true })).items[0];
  return { bytes: item?.bytes ?? 0, frees: item?.reclaimableBytes ?? 0 };
}

function gitText(g: GitInfo): string {
  switch (g.state) {
    case 'repo':
      if (g.dirtyFiles) return `${g.dirtyFiles} uncommitted change(s)`;
      if (g.ahead) return `${g.ahead} unpushed commit(s)`;
      if (!g.upstream && g.lastCommitAt) return 'branch never pushed';
      return 'clean and pushed';
    case 'none':
      return 'not a git repository';
    case 'error':
      return g.message;
    case 'unavailable':
      return 'git not installed';
    default:
      return 'not checked';
  }
}

class ProjectsProvider implements vscode.TreeDataProvider<TreeNode> {
  private readonly changed = new vscode.EventEmitter<TreeNode | undefined | void>();
  readonly onDidChangeTreeData = this.changed.event;
  private readonly data = new Map<string, Project[]>();
  private readonly loading = new Map<string, Promise<Project[]>>();

  refresh(): void {
    this.data.clear();
    this.loading.clear();
    this.changed.fire();
  }

  projectsOf(root: string): Project[] {
    return this.data.get(root) ?? [];
  }

  private load(root: string): Promise<Project[]> {
    const existing = this.loading.get(root);
    if (existing) return existing;
    const p = Promise.resolve(
      vscode.window.withProgress({ location: { viewId: 'dormant.projects' } }, () => scan(root, { maxDepth: settings().scanDepth })),
    )
      .catch(() => [] as Project[])
      .then((list) => {
        this.data.set(root, list);
        return list;
      });
    this.loading.set(root, p);
    return p;
  }

  async getChildren(node?: TreeNode): Promise<TreeNode[]> {
    if (!node) {
      const roots = settings().roots;
      await Promise.all(roots.map((r) => this.load(r)));
      return roots.map((root) => ({ type: 'root', root }));
    }
    if (node.type === 'root') {
      const list = (await this.load(node.root)).filter((p) => p.artifacts.length > 0 || p.manifest);
      return list
        .map((project) => ({ project, size: removable(project).bytes }))
        .sort((a, b) => Number(b.project.sleeping) - Number(a.project.sleeping) || b.size - a.size)
        .map(({ project }) => ({ type: 'project', project, root: node.root }));
    }
    return [];
  }

  getTreeItem(node: TreeNode): vscode.TreeItem {
    if (node.type === 'root') {
      const projects = this.projectsOf(node.root);
      const total = projects.filter((p) => !p.sleeping).reduce((n, p) => n + removable(p).bytes, 0);
      const asleep = projects.filter((p) => p.sleeping).length;
      const item = new vscode.TreeItem(path.basename(node.root) || node.root, vscode.TreeItemCollapsibleState.Expanded);
      item.description = `${formatBytes(total)} removable${asleep ? ` · ${asleep} asleep` : ''}`;
      item.tooltip = node.root;
      item.contextValue = 'dormantRoot';
      item.iconPath = new vscode.ThemeIcon('root-folder');
      return item;
    }

    const p = node.project;
    const s = settings();
    const age = p.lastActivity ? Date.now() - p.lastActivity.getTime() : null;
    const idle = age !== null && age >= s.idleDays * DAY_MS;
    const { bytes } = removable(p);
    const item = new vscode.TreeItem(p.name, vscode.TreeItemCollapsibleState.None);
    if (p.sleeping) {
      item.description = `asleep · freed ${formatBytes(p.manifest?.freedBytes ?? 0)}`;
      item.iconPath = new vscode.ThemeIcon('debug-pause', new vscode.ThemeColor('charts.blue'));
    } else {
      item.description = `${formatBytes(bytes)} · ${age === null ? '?' : formatAge(age)}${idle ? ' idle' : ''}`;
      item.iconPath = new vscode.ThemeIcon(idle ? 'history' : 'package', idle ? new vscode.ThemeColor('charts.yellow') : undefined);
    }
    item.contextValue = p.sleeping ? 'dormantProject.asleep' : 'dormantProject.awake';

    const md = new vscode.MarkdownString();
    md.appendMarkdown(`**${p.name}**  \n`);
    md.appendText(p.root);
    md.appendMarkdown(`\n\nLast change: ${age === null ? 'unknown' : formatAge(age) + ' ago'}  \nGit: `);
    md.appendText(gitText(p.git));
    if (p.sleeping && p.manifest) {
      md.appendMarkdown(`\n\nAsleep since ${new Date(p.manifest.sleptAt).toLocaleDateString()}. Wake up runs:\n`);
      for (const step of p.manifest.restore) md.appendMarkdown(`\n- \`${step.command}\``);
    }
    if (p.artifacts.length) {
      md.appendMarkdown('\n\nFolders:\n');
      for (const a of p.artifacts) {
        const note =
          a.category === 'build-output' && !s.includeBuildOutput
            ? ' (kept: build output)'
            : a.category === 'dependencies' && !a.restore
              ? ' (kept: no lockfile)'
              : '';
        md.appendMarkdown(`\n- \`${a.relPath}\` ${formatBytes(a.bytes)}${note}`);
      }
    }
    item.tooltip = md;
    return item;
  }
}

let taskCounter = 0;

/** Run the restore steps one by one as VS Code tasks, so the output is visible in the terminal panel. */
async function runSteps(root: string, label: string, steps: RestoreStep[]): Promise<boolean> {
  const folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(root)) ?? vscode.workspace.workspaceFolders?.[0];
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i] as RestoreStep;
    const id = `dormant-${Date.now()}-${taskCounter++}`;
    const task = new vscode.Task(
      { type: 'dormant', id },
      folder ?? vscode.TaskScope.Global,
      `Wake ${label} (${i + 1}/${steps.length})`,
      'dormant',
      new vscode.ShellExecution(step.command, { cwd: path.resolve(root, step.cwd) }),
    );
    task.presentationOptions = { reveal: vscode.TaskRevealKind.Always, panel: vscode.TaskPanelKind.Shared, clear: false, echo: true };
    const ended = new Promise<number | undefined>((resolve) => {
      const sub = vscode.tasks.onDidEndTaskProcess((e) => {
        if (e.execution.task.definition.id === id) {
          sub.dispose();
          resolve(e.exitCode);
        }
      });
    });
    await vscode.tasks.executeTask(task);
    const code = await ended;
    if (code !== 0) return false;
  }
  return true;
}

async function wake(root: string, label: string, provider: ProjectsProvider): Promise<void> {
  const manifest = await readManifest(root);
  if (!manifest) {
    vscode.window.showInformationMessage(`${label} is not asleep.`);
    return;
  }
  const missing = missingTools(manifest.restore);
  if (missing.length) {
    vscode.window.showErrorMessage(`Can't wake ${label}: ${missing.join(', ')} is not installed or not on PATH.`);
    return;
  }
  const ok = await runSteps(root, label, manifest.restore);
  if (ok) {
    await removeManifest(root);
    vscode.window.showInformationMessage(
      manifest.restore.length ? `${label} is awake. Dependencies are reinstalled.` : `${label} is awake. Caches rebuild on the next run.`,
    );
  } else {
    vscode.window.showErrorMessage(`Waking ${label} failed; see the terminal output. It stays asleep, so you can fix the error and wake it again.`);
  }
  provider.refresh();
}

async function sleep(projects: Project[], explicit: boolean, provider: ProjectsProvider): Promise<void> {
  const s = settings();
  let opts = sleepOptions({ explicit });
  let plan = planSleep(projects, opts);

  if (explicit && !plan.items.length) {
    const skip = plan.skipped[0];
    const name = projects[0]?.name ?? 'This project';
    if (skip?.code === 'git') {
      const pick = await vscode.window.showWarningMessage(
        `${name}: ${skip.reason}.`,
        { modal: true, detail: 'Dormant only removes folders that can be rebuilt, so your code is safe. Still, this project may be work in progress.' },
        'Sleep anyway',
      );
      if (pick !== 'Sleep anyway') return;
      opts = { ...opts, allowDirty: true };
      plan = planSleep(projects, opts);
    } else {
      vscode.window.showInformationMessage(`${name}: ${skip?.reason ?? 'nothing to remove'}.`);
      return;
    }
  }
  if (!plan.items.length) {
    vscode.window.showInformationMessage(`No idle projects to put to sleep (idle = no changes for ${s.idleDays} days).`);
    return;
  }

  const frees = plan.items.reduce((n, i) => n + i.reclaimableBytes, 0);
  const lines = plan.items.slice(0, 15).map((i) => `• ${i.project.name}: ${i.remove.map((a) => a.relPath).join(', ')} (${formatBytes(i.reclaimableBytes)})`);
  if (plan.items.length > 15) lines.push(`… and ${plan.items.length - 15} more`);
  const gitSkips = plan.skipped.filter((x) => x.code === 'git');
  const skipNote = gitSkips.length ? `\n\nSkipped ${gitSkips.length} with unsaved git work: ${gitSkips.map((x) => x.project.name).join(', ')}` : '';
  const title = plan.items.length === 1 ? `Put ${plan.items[0]?.project.name} to sleep?` : `Put ${plan.items.length} idle projects to sleep?`;
  const pick = await vscode.window.showWarningMessage(
    title,
    {
      modal: true,
      detail: `Frees about ${formatBytes(frees)}.\n\n${lines.join('\n')}${skipNote}\n\nOnly rebuildable folders are removed. When you open the project again, Dormant offers to reinstall them.`,
    },
    'Sleep',
  );
  if (pick !== 'Sleep') return;

  let freed = 0;
  const errors: string[] = [];
  await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Dormant' }, async (progress) => {
    for (const item of plan.items) {
      progress.report({ message: `Putting ${item.project.name} to sleep…`, increment: 100 / plan.items.length });
      const res = await executeSleep(item);
      freed += res.freedBytes;
      errors.push(...res.errors.map((e) => `${item.project.name}/${e.artifact.relPath}: ${e.message}`));
    }
  });
  if (errors.length) vscode.window.showWarningMessage(`Some folders could not be removed: ${errors.join('; ')}`);
  vscode.window.showInformationMessage(`${plan.items.length} project(s) asleep. Freed ${formatBytes(freed)}.`);
  provider.refresh();
}

async function promptWake(provider: ProjectsProvider, force: boolean): Promise<void> {
  if (!force && !settings().promptOnOpen) return;
  for (const folder of vscode.workspace.workspaceFolders ?? []) {
    const asleep = (await scan(folder.uri.fsPath, { maxDepth: 3, measure: false, git: false })).filter((p) => p.manifest);
    if (!asleep.length) {
      if (force) vscode.window.showInformationMessage(`Nothing in ${folder.name} is asleep.`);
      continue;
    }
    const label = (p: Project) => (p.root === folder.uri.fsPath ? folder.name : `${folder.name}/${p.name}`);
    const message =
      asleep.length === 1
        ? `${label(asleep[0] as Project)} is asleep: its dependencies were removed to save disk space.`
        : `${asleep.length} projects in ${folder.name} are asleep: their dependencies were removed to save disk space.`;
    const pick = await vscode.window.showInformationMessage(message, 'Wake up', 'Not now');
    if (pick !== 'Wake up') continue;
    for (const p of asleep) await wake(p.root, label(p), provider);
  }
}

export function activate(context: vscode.ExtensionContext): void {
  const provider = new ProjectsProvider();
  const view = vscode.window.createTreeView('dormant.projects', { treeDataProvider: provider, showCollapseAll: true });

  const updateRoots = async (roots: string[]) => {
    await vscode.workspace.getConfiguration('dormant').update('roots', roots, vscode.ConfigurationTarget.Global);
  };

  context.subscriptions.push(
    view,
    vscode.commands.registerCommand('dormant.refresh', () => provider.refresh()),
    vscode.commands.registerCommand('dormant.addRoot', async () => {
      const picked = await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, canSelectMany: false, openLabel: 'Use as projects folder' });
      const dir = picked?.[0]?.fsPath;
      if (!dir) return;
      const roots = settings().roots;
      if (!roots.includes(dir)) await updateRoots([...roots, dir]);
    }),
    vscode.commands.registerCommand('dormant.removeRoot', async (node?: TreeNode) => {
      if (node?.type !== 'root') return;
      await updateRoots(settings().roots.filter((r) => r !== node.root));
    }),
    vscode.commands.registerCommand('dormant.sleepProject', async (node?: TreeNode) => {
      if (node?.type === 'project') await sleep([node.project], true, provider);
    }),
    vscode.commands.registerCommand('dormant.sleepIdle', async (node?: TreeNode) => {
      const roots = node?.type === 'root' ? [node.root] : settings().roots;
      if (!roots.length) {
        vscode.window.showInformationMessage('Add a projects folder first.');
        return;
      }
      await provider.getChildren();
      await sleep(roots.flatMap((r) => provider.projectsOf(r)), false, provider);
    }),
    vscode.commands.registerCommand('dormant.wakeProject', async (node?: TreeNode) => {
      if (node?.type === 'project') await wake(node.project.root, node.project.name, provider);
    }),
    vscode.commands.registerCommand('dormant.openProject', async (node?: TreeNode) => {
      if (node?.type === 'project') await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(node.project.root), { forceNewWindow: true });
    }),
    vscode.commands.registerCommand('dormant.wakeCurrent', () => promptWake(provider, true)),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('dormant')) provider.refresh();
    }),
  );

  void promptWake(provider, false);
}

export function deactivate(): void {}
