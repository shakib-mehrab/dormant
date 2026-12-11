import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { GitInfo } from './types.ts';
import { MANIFEST_NAME } from './util.ts';

interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
  notFound: boolean;
}

function runGit(args: string[], cwd: string): Promise<RunResult> {
  return new Promise((resolve) => {
    // core.fsmonitor=false: never let repository config start a helper program while we only read status
    execFile(
      'git',
      ['-c', 'core.fsmonitor=false', ...args],
      { cwd, windowsHide: true, timeout: 20_000, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout, stderr) => {
        const errCode = (error as { code?: unknown } | null)?.code;
        resolve({
          code: error ? (typeof errCode === 'number' ? errCode : null) : 0,
          stdout: String(stdout),
          stderr: String(stderr),
          notFound: errCode === 'ENOENT',
        });
      },
    );
  });
}

/** Git state of the project folder (limited to that folder when it sits inside a bigger repo). */
export async function getGitInfo(dir: string): Promise<GitInfo> {
  const st = await runGit(['status', '--porcelain=v2', '--branch', '--untracked-files=normal', '--', '.'], dir);
  if (st.notFound) return { state: 'unavailable', message: 'git is not installed' };
  if (st.code !== 0) {
    const msg = st.stderr.trim();
    if (/not a git repository/i.test(msg)) return { state: 'none' };
    if (/dubious ownership/i.test(msg)) {
      return {
        state: 'error',
        message: `git refuses to read this folder (it is owned by another user). Fix: git config --global --add safe.directory "${dir.replace(/\\/g, '/')}"`,
      };
    }
    return { state: 'error', message: msg.split(/\r?\n/)[0] || 'git status failed' };
  }

  let branch: string | null = null;
  let upstream: string | null = null;
  let ahead = 0;
  let behind = 0;
  let dirtyFiles = 0;
  for (const line of st.stdout.split(/\r?\n/)) {
    if (!line) continue;
    if (line.startsWith('# branch.head ')) {
      const b = line.slice('# branch.head '.length);
      branch = b === '(detached)' ? null : b;
    } else if (line.startsWith('# branch.upstream ')) {
      upstream = line.slice('# branch.upstream '.length);
    } else if (line.startsWith('# branch.ab ')) {
      const m = /\+(\d+) -(\d+)/.exec(line);
      if (m) {
        ahead = Number(m[1]);
        behind = Number(m[2]);
      }
    } else if (!line.startsWith('#')) {
      if (line.endsWith(MANIFEST_NAME)) continue;
      dirtyFiles++;
    }
  }

  const log = await runGit(['log', '-1', '--format=%ct', '--', '.'], dir);
  const ts = log.code === 0 ? Number(log.stdout.trim()) : NaN;
  const lastCommitAt = Number.isFinite(ts) && ts > 0 ? new Date(ts * 1000) : null;

  return { state: 'repo', branch, upstream, ahead, behind, dirtyFiles, lastCommitAt };
}

/** Add .dormant.json to the repo's local exclude file so it never shows up as a change. */
export async function ensureManifestIgnored(dir: string): Promise<void> {
  const r = await runGit(['rev-parse', '--git-path', 'info/exclude'], dir);
  if (r.code !== 0) return;
  const excludePath = path.resolve(dir, r.stdout.trim());
  const current = await fs.readFile(excludePath, 'utf8').catch(() => '');
  if (current.split(/\r?\n/).some((l) => l.trim() === MANIFEST_NAME)) return;
  await fs.mkdir(path.dirname(excludePath), { recursive: true });
  const prefix = current && !current.endsWith('\n') ? '\n' : '';
  await fs.appendFile(excludePath, `${prefix}# added by dormant\n${MANIFEST_NAME}\n`);
}

/** Why git state should stop an automatic sleep, or null when it's fine. */
export function gitBlocker(git: GitInfo): string | null {
  switch (git.state) {
    case 'error':
      return `can't check git: ${git.message}`;
    case 'repo':
      if (git.dirtyFiles > 0) return `${git.dirtyFiles} uncommitted change${git.dirtyFiles === 1 ? '' : 's'}`;
      if (git.ahead > 0) return `${git.ahead} unpushed commit${git.ahead === 1 ? '' : 's'}`;
      if (!git.upstream && git.lastCommitAt) return `branch "${git.branch ?? 'HEAD'}" was never pushed`;
      return null;
    default:
      return null;
  }
}
