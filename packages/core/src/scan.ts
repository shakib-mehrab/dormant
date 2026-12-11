import { promises as fs } from 'node:fs';
import path from 'node:path';
import { detectKinds, detectNode, detectPython, matchRule, nodeInstallCommand, venvRestore, VENV_RULE, type Rule } from './detect.ts';
import { getGitInfo } from './git.ts';
import { readManifest } from './manifest.ts';
import type { Artifact, NodeInfo, Project, ProjectKind, PythonInfo } from './types.ts';
import { exists, MANIFEST_NAME, mapPool, measureDir, readDirSafe, toPosix } from './util.ts';

export interface ScanOptions {
  /** How many folder levels below the scanned folder to look. Default 6. */
  maxDepth?: number;
  /** Measure artifact sizes (slower). Default true. */
  measure?: boolean;
  /** Read git status (slower). Default true. */
  git?: boolean;
  onDirectory?: (dir: string) => void;
}

interface FoundArtifact {
  abs: string;
  rule: Rule;
}

interface Draft {
  root: string;
  names: Set<string>;
  kinds: Set<ProjectKind>;
  node: NodeInfo | null;
  python: PythonInfo | null;
  artifacts: FoundArtifact[];
  lastMtime: number;
}

/** Folders that are never walked into. */
const NEVER_DESCEND = new Set(['.git', '.hg', '.svn', 'node_modules']);

async function isVenv(dir: string): Promise<boolean> {
  return exists(path.join(dir, 'pyvenv.cfg'));
}

/** Does a folder with `kinds` belong to the project `current` (workspace member, Gradle module, ...)? */
function isMember(current: Draft, kinds: ProjectKind[]): boolean {
  if (current.node?.workspace && kinds.includes('node')) return true;
  if (current.kinds.has('gradle') && kinds.includes('gradle')) return true;
  if (current.kinds.has('dotnet') && kinds.includes('dotnet')) return true;
  if (current.kinds.has('rust') && kinds.includes('rust')) return true;
  if (current.kinds.has('python') && kinds.length === 1 && kinds[0] === 'python') return true;
  return false;
}

async function createDraft(dir: string, names: Set<string>, kinds: ProjectKind[]): Promise<Draft> {
  return {
    root: dir,
    names,
    kinds: new Set(kinds),
    node: kinds.includes('node') ? await detectNode(dir, names) : null,
    python: kinds.includes('python') ? detectPython(names) : null,
    artifacts: [],
    lastMtime: 0,
  };
}

/** Find projects under `root` and what each of them holds that can be removed. */
export async function scan(root: string, opts: ScanOptions = {}): Promise<Project[]> {
  const scanRoot = path.resolve(root);
  const maxDepth = opts.maxDepth ?? 6;
  const drafts: Draft[] = [];

  async function walk(dir: string, depth: number, current: Draft | null): Promise<void> {
    opts.onDirectory?.(dir);
    const entries = await readDirSafe(dir);
    const names = new Set(entries.map((e) => e.name));
    const kinds = detectKinds(names);

    let project = current;
    let unitRoot = false;
    if (kinds.length) {
      if (current && isMember(current, kinds)) {
        for (const k of kinds) current.kinds.add(k);
      } else {
        project = await createDraft(dir, names, kinds);
        drafts.push(project);
      }
      unitRoot = true;
    }

    const subdirs: string[] = [];
    const files: string[] = [];
    for (const e of entries) {
      if (e.isSymbolicLink()) continue;
      const full = path.join(dir, e.name);
      if (e.isFile()) {
        if (project && e.name !== MANIFEST_NAME) files.push(full);
        continue;
      }
      if (!e.isDirectory()) continue;
      if (project) {
        const rule = matchRule(e.name, project.kinds, unitRoot);
        if (rule) {
          project.artifacts.push({ abs: full, rule });
          continue;
        }
      }
      if (NEVER_DESCEND.has(e.name)) continue;
      if (await isVenv(full)) {
        if (project && unitRoot) project.artifacts.push({ abs: full, rule: VENV_RULE });
        continue;
      }
      if (depth < maxDepth) subdirs.push(full);
    }

    if (project && files.length) {
      for (let i = 0; i < files.length; i += 64) {
        const stats = await Promise.all(files.slice(i, i + 64).map((f) => fs.stat(f).catch(() => null)));
        for (const s of stats) if (s && s.mtimeMs > project.lastMtime) project.lastMtime = s.mtimeMs;
      }
    }

    await Promise.all(subdirs.map((s) => walk(s, depth + 1, project)));
  }

  await walk(scanRoot, 0, null);
  drafts.sort((a, b) => a.root.localeCompare(b.root));
  return mapPool(drafts, 4, (d) => finalize(d, scanRoot, opts));
}

async function finalize(d: Draft, scanRoot: string, opts: ScanOptions): Promise<Project> {
  const artifacts: Artifact[] = await Promise.all(
    d.artifacts.map(async ({ abs, rule }) => {
      const size = opts.measure === false ? { bytes: 0, exclusiveBytes: 0, files: 0 } : await measureDir(abs);
      const relPath = toPosix(path.relative(d.root, abs));
      const artifact: Artifact = {
        path: abs,
        relPath,
        kind: rule.kind,
        category: rule.category,
        bytes: size.bytes,
        reclaimableBytes: size.exclusiveBytes,
        files: size.files,
        restore: null,
      };
      if (rule.category === 'dependencies') {
        if (rule === VENV_RULE) {
          artifact.restore = await venvRestore(relPath, abs, d.python, d.names);
          if (!artifact.restore) artifact.note = 'no requirements.txt / uv.lock / poetry.lock, so it can\'t be rebuilt exactly';
        } else {
          const cmd = d.node ? nodeInstallCommand(d.node) : null;
          artifact.restore = cmd ? [{ cwd: '.', command: cmd }] : null;
          if (!cmd) artifact.note = 'no lockfile, so it can\'t be reinstalled exactly';
        }
      }
      return artifact;
    }),
  );
  artifacts.sort((a, b) => a.relPath.localeCompare(b.relPath));

  const git = opts.git === false ? ({ state: 'unchecked' } as const) : await getGitInfo(d.root);
  const manifest = await readManifest(d.root);
  let sleeping = false;
  if (manifest) {
    const deps = manifest.removed.filter((r) => r.category === 'dependencies');
    const restored = deps.length > 0 && (await Promise.all(deps.map((r) => exists(path.join(d.root, r.relPath))))).every(Boolean);
    sleeping = !restored;
  }

  const lastSourceChange = d.lastMtime ? new Date(d.lastMtime) : null;
  const commitTime = git.state === 'repo' && git.lastCommitAt ? git.lastCommitAt.getTime() : 0;
  const latest = Math.max(d.lastMtime, commitTime);

  return {
    root: d.root,
    name: path.relative(scanRoot, d.root) || path.basename(d.root),
    kinds: [...d.kinds],
    node: d.node,
    python: d.python,
    artifacts,
    lastSourceChange,
    lastActivity: latest ? new Date(latest) : null,
    git,
    manifest,
    sleeping,
  };
}
