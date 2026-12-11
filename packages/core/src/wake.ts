import { spawn } from 'node:child_process';
import path from 'node:path';
import { readManifest, removeManifest } from './manifest.ts';
import type { RestoreStep } from './types.ts';
import { commandExists } from './util.ts';

/** Programs the restore steps need that aren't on PATH. */
export function missingTools(steps: RestoreStep[]): string[] {
  const tools = new Set(steps.map((s) => s.command.trim().split(/\s+/)[0] as string));
  return [...tools].filter((t) => !commandExists(t));
}

export type StepRunner = (step: RestoreStep, cwd: string) => Promise<number>;

/** Run a step in the system shell with output shown in the current terminal. */
export const runInShell: StepRunner = (step, cwd) =>
  new Promise((resolve) => {
    const child = spawn(step.command, { cwd, shell: true, stdio: 'inherit' });
    child.on('error', () => resolve(1));
    child.on('close', (code) => resolve(code ?? 1));
  });

export interface WakeResult {
  ok: boolean;
  steps: RestoreStep[];
  failed?: { step: RestoreStep; code: number };
}

/** Run the project's restore steps; the manifest is removed only when all of them succeed. */
export async function wakeProject(root: string, run: StepRunner = runInShell): Promise<WakeResult> {
  const manifest = await readManifest(root);
  if (!manifest) return { ok: true, steps: [] };
  for (const step of manifest.restore) {
    const code = await run(step, path.resolve(root, step.cwd));
    if (code !== 0) return { ok: false, steps: manifest.restore, failed: { step, code } };
  }
  await removeManifest(root);
  return { ok: true, steps: manifest.restore };
}
