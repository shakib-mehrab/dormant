import { existsSync, promises as fs, type Dirent } from 'node:fs';
import path from 'node:path';

export const VERSION = '0.1.0';
export const MANIFEST_NAME = '.dormant.json';
export const DAY_MS = 86_400_000;

export async function exists(p: string): Promise<boolean> {
  try {
    await fs.lstat(p);
    return true;
  } catch {
    return false;
  }
}

export async function readJson<T>(p: string): Promise<T | null> {
  try {
    return JSON.parse(await fs.readFile(p, 'utf8')) as T;
  } catch {
    return null;
  }
}

export async function readDirSafe(p: string): Promise<Dirent[]> {
  try {
    return await fs.readdir(p, { withFileTypes: true });
  } catch {
    return [];
  }
}

export interface SizeResult {
  bytes: number;
  exclusiveBytes: number;
  files: number;
}

/** Total size of a folder. Symlinks/junctions are not followed; hard-linked files count as non-exclusive. */
export async function measureDir(root: string): Promise<SizeResult> {
  const result: SizeResult = { bytes: 0, exclusiveBytes: 0, files: 0 };
  const stack = [root];
  while (stack.length) {
    const batch = stack.splice(0, 16);
    await Promise.all(
      batch.map(async (dir) => {
        const files: string[] = [];
        for (const e of await readDirSafe(dir)) {
          if (e.isSymbolicLink()) continue;
          const full = path.join(dir, e.name);
          if (e.isDirectory()) stack.push(full);
          else if (e.isFile()) files.push(full);
        }
        for (let i = 0; i < files.length; i += 64) {
          const stats = await Promise.all(files.slice(i, i + 64).map((f) => fs.lstat(f).catch(() => null)));
          for (const s of stats) {
            if (!s) continue;
            result.bytes += s.size;
            result.files += 1;
            if (s.nlink <= 1) result.exclusiveBytes += s.size;
          }
        }
      }),
    );
  }
  return result;
}

export async function mapPool<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i] as T);
    }
  });
  await Promise.all(workers);
  return out;
}

/** Is `cmd` runnable from PATH? */
export function commandExists(cmd: string): boolean {
  const exts = process.platform === 'win32' ? (process.env.PATHEXT ?? '.EXE;.CMD;.BAT;.COM').split(';') : [''];
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      if (existsSync(path.join(dir, cmd + ext.toLowerCase())) || existsSync(path.join(dir, cmd + ext))) return true;
    }
  }
  return false;
}

export function toPosix(p: string): string {
  return p.split(path.sep).join('/');
}

export function quoteArg(s: string): string {
  return /[\s"']/.test(s) ? `"${s.replace(/"/g, '\\"')}"` : s;
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v >= 100 ? 0 : 1)} ${units[i]}`;
}

/** "30d", "6w", "3m", "1y", "12h" or a bare number of days -> milliseconds. */
export function parseDuration(s: string): number {
  const m = /^(\d+(?:\.\d+)?)\s*([hdwmy])?$/i.exec(s.trim());
  if (!m) throw new Error(`Invalid duration "${s}". Use e.g. 30d, 6w, 3m or 1y.`);
  const n = parseFloat(m[1] as string);
  const unit = (m[2] ?? 'd').toLowerCase();
  const mult: Record<string, number> = { h: 3_600_000, d: DAY_MS, w: 7 * DAY_MS, m: 30 * DAY_MS, y: 365 * DAY_MS };
  return n * (mult[unit] as number);
}

/** Short age like "today", "12d", "5mo", "2y". */
export function formatAge(ms: number): string {
  const days = Math.floor(ms / DAY_MS);
  if (days < 1) return 'today';
  if (days < 60) return `${days}d`;
  if (days < 730) return `${Math.floor(days / 30)}mo`;
  return `${Math.floor(days / 365)}y`;
}
