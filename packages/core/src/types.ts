export type ProjectKind = 'node' | 'python' | 'gradle' | 'dotnet' | 'rust';

/**
 * dependencies: installed packages, restored by an install command (node_modules, .venv)
 * cache:        rebuilt automatically by the next dev/build run (.next, __pycache__, .gradle)
 * build-output: produced by a build; can hold files people want to keep, so opt-in only (dist, build, bin)
 */
export type ArtifactCategory = 'dependencies' | 'cache' | 'build-output';

export type PackageManager = 'pnpm' | 'npm' | 'yarn' | 'bun';

export interface RestoreStep {
  /** Working directory, relative to the project root ("." for the root). */
  cwd: string;
  command: string;
}

export interface Artifact {
  /** Absolute path. */
  path: string;
  /** Path relative to the project root, with forward slashes. */
  relPath: string;
  kind: string;
  category: ArtifactCategory;
  bytes: number;
  /** Bytes that are really freed on delete (files hard-linked elsewhere, e.g. the pnpm store, are excluded). */
  reclaimableBytes: number;
  files: number;
  /** For dependencies: how to rebuild them. null = cannot be restored exactly, so it is never removed. */
  restore: RestoreStep[] | null;
  note?: string;
}

export interface NodeInfo {
  packageManager: PackageManager | null;
  lockfile: string | null;
  workspace: boolean;
  yarnBerry: boolean;
}

export interface PythonInfo {
  tool: 'uv' | 'poetry' | 'pip' | null;
  lockfile: string | null;
}

export type GitInfo =
  | { state: 'unchecked' }
  | { state: 'none' }
  | { state: 'unavailable'; message: string }
  | { state: 'error'; message: string }
  | {
      state: 'repo';
      branch: string | null;
      upstream: string | null;
      ahead: number;
      behind: number;
      dirtyFiles: number;
      lastCommitAt: Date | null;
    };

export interface ManifestEntry {
  relPath: string;
  kind: string;
  category: ArtifactCategory;
  bytes: number;
}

export interface Manifest {
  tool: 'dormant';
  version: 1;
  sleptAt: string;
  removed: ManifestEntry[];
  restore: RestoreStep[];
  freedBytes: number;
}

export interface Project {
  root: string;
  /** Path relative to the scanned folder (or the folder name when the project is the scanned folder). */
  name: string;
  kinds: ProjectKind[];
  node: NodeInfo | null;
  python: PythonInfo | null;
  artifacts: Artifact[];
  lastSourceChange: Date | null;
  /** Latest of the last source file change and the last git commit. */
  lastActivity: Date | null;
  git: GitInfo;
  manifest: Manifest | null;
  /** True when a manifest exists and the removed dependencies have not been reinstalled yet. */
  sleeping: boolean;
}
