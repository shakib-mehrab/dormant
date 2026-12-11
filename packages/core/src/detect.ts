import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { ArtifactCategory, NodeInfo, PackageManager, ProjectKind, PythonInfo, RestoreStep } from './types.ts';
import { commandExists, quoteArg, readJson } from './util.ts';

export function detectKinds(names: Set<string>): ProjectKind[] {
  const kinds: ProjectKind[] = [];
  if (names.has('package.json')) kinds.push('node');
  if (['pyproject.toml', 'requirements.txt', 'setup.py', 'Pipfile', 'uv.lock'].some((n) => names.has(n))) kinds.push('python');
  if (['settings.gradle', 'settings.gradle.kts', 'build.gradle', 'build.gradle.kts'].some((n) => names.has(n))) kinds.push('gradle');
  for (const n of names) {
    if (/\.(sln|csproj|fsproj|vbproj)$/i.test(n)) {
      kinds.push('dotnet');
      break;
    }
  }
  if (names.has('Cargo.toml')) kinds.push('rust');
  return kinds;
}

const NODE_LOCKFILES: Array<[string, PackageManager]> = [
  ['pnpm-lock.yaml', 'pnpm'],
  ['package-lock.json', 'npm'],
  ['npm-shrinkwrap.json', 'npm'],
  ['yarn.lock', 'yarn'],
  ['bun.lock', 'bun'],
  ['bun.lockb', 'bun'],
];

interface PackageJson {
  packageManager?: unknown;
  workspaces?: unknown;
}

export async function detectNode(dir: string, names: Set<string>): Promise<NodeInfo> {
  const pkg = await readJson<PackageJson>(path.join(dir, 'package.json'));
  let lockfile: string | null = null;
  let pm: PackageManager | null = null;
  for (const [file, manager] of NODE_LOCKFILES) {
    if (names.has(file)) {
      lockfile = file;
      pm = manager;
      break;
    }
  }
  if (!pm && typeof pkg?.packageManager === 'string') {
    const name = pkg.packageManager.split('@')[0];
    if (name === 'pnpm' || name === 'npm' || name === 'yarn' || name === 'bun') pm = name;
  }
  let workspace = Array.isArray(pkg?.workspaces) || (typeof pkg?.workspaces === 'object' && pkg?.workspaces !== null);
  if (!workspace && names.has('pnpm-workspace.yaml')) {
    // A pnpm-workspace.yaml can also exist only for settings (e.g. allowBuilds); it is a workspace only with `packages:`
    const text = await fs.readFile(path.join(dir, 'pnpm-workspace.yaml'), 'utf8').catch(() => '');
    workspace = /^packages\s*:/m.test(text);
  }
  return { packageManager: pm, lockfile, workspace, yarnBerry: names.has('.yarnrc.yml') };
}

export function nodeInstallCommand(info: NodeInfo): string | null {
  if (!info.lockfile) return null;
  switch (info.packageManager) {
    case 'pnpm':
      return 'pnpm install --frozen-lockfile';
    case 'npm':
      return 'npm ci';
    case 'yarn':
      return info.yarnBerry ? 'yarn install --immutable' : 'yarn install --frozen-lockfile';
    case 'bun':
      return 'bun install --frozen-lockfile';
    default:
      return null;
  }
}

export function detectPython(names: Set<string>): PythonInfo {
  if (names.has('uv.lock')) return { tool: 'uv', lockfile: 'uv.lock' };
  if (names.has('poetry.lock')) return { tool: 'poetry', lockfile: 'poetry.lock' };
  if (names.has('requirements.txt')) return { tool: 'pip', lockfile: 'requirements.txt' };
  return { tool: null, lockfile: null };
}

async function venvPythonVersion(venvDir: string): Promise<string | null> {
  const cfg = await fs.readFile(path.join(venvDir, 'pyvenv.cfg'), 'utf8').catch(() => '');
  const m = /^version(?:_info)?\s*=\s*(\d+)\.(\d+)/m.exec(cfg);
  return m ? `${m[1]}.${m[2]}` : null;
}

/** How to rebuild a virtual environment, or null when it can't be rebuilt reliably. */
export async function venvRestore(
  venvRel: string,
  venvAbs: string,
  python: PythonInfo | null,
  projectNames: Set<string>,
): Promise<RestoreStep[] | null> {
  if (venvRel === '.venv' && python?.tool === 'uv') return [{ cwd: '.', command: 'uv sync' }];
  if (venvRel === '.venv' && python?.tool === 'poetry') return [{ cwd: '.', command: 'poetry install' }];
  if (!projectNames.has('requirements.txt')) return null;
  const venv = quoteArg(venvRel);
  const version = await venvPythonVersion(venvAbs);
  if (commandExists('uv')) {
    return [
      { cwd: '.', command: `uv venv ${venv}${version ? ` --python ${version}` : ''}` },
      { cwd: '.', command: `uv pip install --python ${venv} -r requirements.txt` },
    ];
  }
  return [
    { cwd: '.', command: `python -m venv ${venv}` },
    { cwd: '.', command: `python -m pip --python ${venv} install -r requirements.txt` },
  ];
}

export interface Rule {
  names: string[];
  kinds: ProjectKind[] | 'any';
  category: ArtifactCategory;
  kind: string;
  /** Only match directly in a project (or workspace member/module) root, never deeper. */
  rootOnly: boolean;
}

export const RULES: Rule[] = [
  { names: ['node_modules'], kinds: ['node'], category: 'dependencies', kind: 'node_modules', rootOnly: true },
  {
    names: ['.next', '.nuxt', '.svelte-kit', '.turbo', '.open-next', '.wrangler', '.parcel-cache', '.angular', '.docusaurus', '.vite'],
    kinds: ['node'],
    category: 'cache',
    kind: 'framework cache',
    rootOnly: true,
  },
  { names: ['coverage', '.nyc_output'], kinds: ['node', 'python'], category: 'cache', kind: 'test coverage', rootOnly: true },
  { names: ['dist', 'build', 'out', '.output', 'storybook-static'], kinds: ['node', 'python'], category: 'build-output', kind: 'build output', rootOnly: true },
  { names: ['__pycache__'], kinds: 'any', category: 'cache', kind: 'python bytecode', rootOnly: false },
  { names: ['.pytest_cache', '.mypy_cache', '.ruff_cache', '.tox'], kinds: 'any', category: 'cache', kind: 'python tool cache', rootOnly: true },
  { names: ['.gradle', '.kotlin', '.cxx'], kinds: ['gradle'], category: 'cache', kind: 'gradle cache', rootOnly: true },
  { names: ['build'], kinds: ['gradle'], category: 'build-output', kind: 'gradle build', rootOnly: true },
  { names: ['obj'], kinds: ['dotnet'], category: 'cache', kind: '.NET intermediate', rootOnly: true },
  { names: ['bin'], kinds: ['dotnet'], category: 'build-output', kind: '.NET build', rootOnly: true },
  { names: ['target'], kinds: ['rust'], category: 'cache', kind: 'cargo target', rootOnly: true },
];

export const VENV_RULE: Rule = { names: [], kinds: 'any', category: 'dependencies', kind: 'python venv', rootOnly: true };

export function matchRule(name: string, kinds: Iterable<ProjectKind>, atUnitRoot: boolean): Rule | null {
  const kindSet = new Set(kinds);
  for (const rule of RULES) {
    if (!rule.names.includes(name)) continue;
    if (rule.rootOnly && !atUnitRoot) continue;
    if (rule.kinds !== 'any' && !rule.kinds.some((k) => kindSet.has(k))) continue;
    return rule;
  }
  return null;
}
