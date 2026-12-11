import { promises as fs } from 'node:fs';
import { ensureManifestIgnored, gitBlocker } from './git.ts';
import { dedupeSteps, mergeManifest, readManifest, removeManifest, writeManifest } from './manifest.ts';
import type { Artifact, ManifestEntry, Project, RestoreStep } from './types.ts';
import { formatAge } from './util.ts';

export interface SleepOptions {
  /** Only projects with no activity for this long (ignored when `explicit`). */
  idleMs?: number;
  /** Also remove build output folders (dist, build, out, bin). */
  includeBuildOutput?: boolean;
  /** Also sleep projects with uncommitted/unpushed git work. */
  allowDirty?: boolean;
  /** The user picked these projects by hand: skip the idle check. */
  explicit?: boolean;
  now?: number;
}

export interface SleepCandidate {
  project: Project;
  remove: Artifact[];
  kept: Array<{ artifact: Artifact; reason: string }>;
  restore: RestoreStep[];
  bytes: number;
  reclaimableBytes: number;
}

export type SkipCode = 'active' | 'git' | 'nothing';

export interface SleepPlan {
  items: SleepCandidate[];
  skipped: Array<{ project: Project; code: SkipCode; reason: string }>;
}

/** Decide what would be removed. Pure: touches nothing on disk. */
export function planSleep(projects: Project[], opts: SleepOptions = {}): SleepPlan {
  const now = opts.now ?? Date.now();
  const plan: SleepPlan = { items: [], skipped: [] };

  for (const project of projects) {
    const remove: Artifact[] = [];
    const kept: SleepCandidate['kept'] = [];
    for (const artifact of project.artifacts) {
      if (artifact.category === 'build-output' && !opts.includeBuildOutput) {
        kept.push({ artifact, reason: 'build output (kept unless you include build output)' });
      } else if (artifact.category === 'dependencies' && !artifact.restore) {
        kept.push({ artifact, reason: artifact.note ?? "can't be restored exactly" });
      } else {
        remove.push(artifact);
      }
    }

    if (!remove.length) {
      if (opts.explicit) plan.skipped.push({ project, code: 'nothing', reason: kept.length ? kept.map((k) => `${k.artifact.relPath}: ${k.reason}`).join('; ') : 'nothing to remove' });
      continue;
    }

    if (!opts.explicit && opts.idleMs !== undefined && project.lastActivity) {
      const age = now - project.lastActivity.getTime();
      if (age < opts.idleMs) {
        plan.skipped.push({ project, code: 'active', reason: `active (last change ${formatAge(age)} ago)` });
        continue;
      }
    }

    if (!opts.allowDirty) {
      const blocker = gitBlocker(project.git);
      if (blocker) {
        plan.skipped.push({ project, code: 'git', reason: blocker });
        continue;
      }
    }

    plan.items.push({
      project,
      remove,
      kept,
      restore: dedupeSteps(remove.flatMap((a) => a.restore ?? [])),
      bytes: remove.reduce((n, a) => n + a.bytes, 0),
      reclaimableBytes: remove.reduce((n, a) => n + a.reclaimableBytes, 0),
    });
  }

  plan.items.sort((a, b) => b.reclaimableBytes - a.reclaimableBytes);
  return plan;
}

export interface SleepResult {
  removed: Artifact[];
  errors: Array<{ artifact: Artifact; message: string }>;
  freedBytes: number;
}

const toEntry = (a: Artifact): ManifestEntry => ({ relPath: a.relPath, kind: a.kind, category: a.category, bytes: a.bytes });

/** Remove the planned folders. The manifest is written first, so an interrupted run can still be woken up. */
export async function executeSleep(candidate: SleepCandidate, onArtifact?: (a: Artifact) => void): Promise<SleepResult> {
  const { project } = candidate;
  const previous = await readManifest(project.root);
  await writeManifest(project.root, mergeManifest(previous, candidate.remove.map(toEntry), candidate.restore, 0));
  if (project.git.state === 'repo') await ensureManifestIgnored(project.root).catch(() => undefined);

  const result: SleepResult = { removed: [], errors: [], freedBytes: 0 };
  for (const artifact of candidate.remove) {
    onArtifact?.(artifact);
    try {
      await fs.rm(artifact.path, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
      result.removed.push(artifact);
      result.freedBytes += artifact.reclaimableBytes;
    } catch (e) {
      result.errors.push({ artifact, message: e instanceof Error ? e.message : String(e) });
    }
  }

  if (!result.removed.length && !previous) {
    await removeManifest(project.root);
  } else {
    const restore = dedupeSteps(result.removed.flatMap((a) => a.restore ?? []));
    await writeManifest(project.root, mergeManifest(previous, result.removed.map(toEntry), restore, result.freedBytes));
  }
  return result;
}
