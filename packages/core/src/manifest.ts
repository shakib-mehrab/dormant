import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { Manifest, ManifestEntry, RestoreStep } from './types.ts';
import { MANIFEST_NAME, readJson } from './util.ts';

export function manifestPath(root: string): string {
  return path.join(root, MANIFEST_NAME);
}

export async function readManifest(root: string): Promise<Manifest | null> {
  const m = await readJson<Manifest>(manifestPath(root));
  if (!m || m.tool !== 'dormant' || !Array.isArray(m.removed) || !Array.isArray(m.restore)) return null;
  return m;
}

export async function writeManifest(root: string, manifest: Manifest): Promise<void> {
  await fs.writeFile(manifestPath(root), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
}

export async function removeManifest(root: string): Promise<void> {
  await fs.rm(manifestPath(root), { force: true });
}

export function dedupeSteps(steps: RestoreStep[]): RestoreStep[] {
  const seen = new Set<string>();
  return steps.filter((s) => {
    const key = `${s.cwd}\u0000${s.command}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Combine a previous manifest (if any) with what was removed now. */
export function mergeManifest(
  previous: Manifest | null,
  removed: ManifestEntry[],
  restore: RestoreStep[],
  freedBytes: number,
): Manifest {
  const byPath = new Map<string, ManifestEntry>();
  for (const e of previous?.removed ?? []) byPath.set(e.relPath, e);
  for (const e of removed) byPath.set(e.relPath, e);
  return {
    tool: 'dormant',
    version: 1,
    sleptAt: new Date().toISOString(),
    removed: [...byPath.values()],
    restore: dedupeSteps([...(previous?.restore ?? []), ...restore]),
    freedBytes: (previous?.freedBytes ?? 0) + freedBytes,
  };
}
