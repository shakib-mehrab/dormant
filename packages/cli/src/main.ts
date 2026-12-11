import path from 'node:path';
import { parseArgs } from 'node:util';
import {
  executeSleep,
  formatAge,
  formatBytes,
  missingTools,
  parseDuration,
  planSleep,
  runInShell,
  scan,
  VERSION,
  wakeProject,
  type GitInfo,
  type Project,
} from '../../core/src/index.ts';

const useColor = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code: number) => (s: string) => (useColor ? `\u001b[${code}m${s}\u001b[0m` : s);
const c = { bold: paint(1), dim: paint(2), red: paint(31), green: paint(32), yellow: paint(33), cyan: paint(36) };

const HELP = `dormant ${VERSION}: put idle projects to sleep to free disk space, wake them up when you need them.

Usage
  dormant scan  [folder]            List projects and how much space they can free
  dormant sleep [folder|project]    Remove rebuildable folders from idle projects (dry run unless --yes)
  dormant wake  [project]           Reinstall what was removed, so the project runs again

scan options
  --all                 Also list projects with nothing to remove
  --depth <n>           How many folder levels to search (default 6)
  --no-git              Skip git checks (faster)
  --json                Machine-readable output

sleep options
  --idle <time>         Only projects with no changes for this long (default 30d; e.g. 2w, 3m, 1y)
  --yes                 Really delete. Without it, dormant only shows what it would do
  --include-build-output  Also remove dist/, build/, out/, bin/ (off by default: they can hold release files)
  --allow-dirty         Also sleep projects with uncommitted or unpushed git work
  --depth <n>, --json

wake options
  --all                 Wake every sleeping project under the folder
  --dry-run             Show the commands without running them

What gets removed: node_modules, Python virtual environments, framework caches (.next, .turbo, ...),
__pycache__, .gradle, obj/. Dependencies are only removed when a lockfile can restore them exactly.
Each sleeping project gets a .dormant.json note that says how to wake it up.`;

function fail(msg: string): never {
  console.error(c.red(`error: ${msg}`));
  process.exit(1);
}

function parseDepth(v: string | undefined): number | undefined {
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0) fail(`--depth must be a whole number, got "${v}"`);
  return n;
}

function truncate(s: string, width: number): string {
  if (s.length <= width) return s;
  const keep = width - 3;
  return s.slice(0, Math.ceil(keep / 2)) + '...' + s.slice(s.length - Math.floor(keep / 2));
}

function table(rows: string[][], align: Array<'l' | 'r'>): string {
  const widths = rows[0]!.map((_, i) => Math.max(...rows.map((r) => (r[i] ?? '').length)));
  return rows
    .map((r) => r.map((cell, i) => (align[i] === 'r' ? cell.padStart(widths[i]!) : cell.padEnd(widths[i]!))).join('  ').trimEnd())
    .join('\n');
}

function typeLabel(p: Project): string {
  return p.kinds
    .map((k) => {
      if (k === 'node') return `node/${p.node?.packageManager ?? '?'}`;
      if (k === 'python') return `python${p.python?.tool ? '/' + p.python.tool : ''}`;
      return k;
    })
    .join(',');
}

function gitLabel(g: GitInfo): string {
  switch (g.state) {
    case 'repo':
      if (g.dirtyFiles) return `${g.dirtyFiles} changed`;
      if (g.ahead) return `${g.ahead} unpushed`;
      if (!g.upstream && g.lastCommitAt) return 'not pushed';
      return 'ok';
    case 'none':
      return 'no git';
    case 'error':
      return 'error';
    case 'unavailable':
      return 'n/a';
    default:
      return '';
  }
}

/** Bytes removable with default settings (build output excluded, unrestorable deps excluded). */
function removable(p: Project): { bytes: number; frees: number } {
  const plan = planSleep([p], { explicit: true, allowDirty: true });
  const item = plan.items[0];
  return { bytes: item?.bytes ?? 0, frees: item?.reclaimableBytes ?? 0 };
}

function progress(): { tick: (dir: string) => void; done: () => void } {
  if (!process.stderr.isTTY) return { tick: () => undefined, done: () => undefined };
  let n = 0;
  let last = 0;
  return {
    tick: () => {
      n++;
      const now = Date.now();
      if (now - last > 100) {
        last = now;
        process.stderr.write(`\rScanning... ${n} folders`);
      }
    },
    done: () => process.stderr.write('\r\u001b[K'),
  };
}

async function doScan(target: string, depth: number | undefined, git: boolean): Promise<Project[]> {
  const p = progress();
  try {
    return await scan(target, { maxDepth: depth, git, onDirectory: p.tick });
  } finally {
    p.done();
  }
}

function jsonReplacer(_key: string, value: unknown): unknown {
  return value instanceof Date ? value.toISOString() : value;
}

async function cmdScan(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { all: { type: 'boolean' }, depth: { type: 'string' }, 'no-git': { type: 'boolean' }, json: { type: 'boolean' } },
  });
  const target = path.resolve(positionals[0] ?? '.');
  const projects = await doScan(target, parseDepth(values.depth), !values['no-git']);
  if (values.json) {
    console.log(JSON.stringify(projects, jsonReplacer, 2));
    return;
  }
  const now = Date.now();
  const rows = projects
    .map((p) => ({ p, r: removable(p) }))
    .filter(({ p, r }) => values.all || r.bytes > 0 || p.manifest)
    .sort((a, b) => b.r.bytes - a.r.bytes);

  if (!rows.length) {
    console.log(`No projects with removable folders under ${target}. (${projects.length} projects found; --all lists them.)`);
    return;
  }
  const header = ['PROJECT', 'TYPE', 'ACTIVE', 'REMOVABLE', 'FREES', 'GIT', 'STATE'];
  const body = rows.map(({ p, r }) => [
    truncate(p.name, 44),
    typeLabel(p),
    p.lastActivity ? formatAge(now - p.lastActivity.getTime()) : '-',
    r.bytes ? formatBytes(r.bytes) : '-',
    r.frees ? formatBytes(r.frees) : '-',
    gitLabel(p.git),
    p.sleeping ? 'asleep' : p.manifest ? 'awake*' : '',
  ]);
  const lines = table([header, ...body], ['l', 'l', 'r', 'r', 'r', 'l', 'l']).split('\n');
  console.log(c.bold(lines[0] ?? ''));
  console.log(lines.slice(1).join('\n'));
  const total = rows.reduce((n, { r }) => n + r.bytes, 0);
  const frees = rows.reduce((n, { r }) => n + r.frees, 0);
  console.log(
    `\n${rows.length} of ${projects.length} projects shown. Removable ${c.bold(formatBytes(total))}, frees ${c.bold(formatBytes(frees))} on disk.`,
  );
  console.log(
    c.dim(
      'ACTIVE = time since last change. FREES excludes files shared with the pnpm store.\n' +
        'Build output (dist/, build/, out/, bin/) is not counted; use sleep --include-build-output for it.',
    ),
  );
}

async function cmdSleep(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      idle: { type: 'string' },
      yes: { type: 'boolean', short: 'y' },
      'include-build-output': { type: 'boolean' },
      'allow-dirty': { type: 'boolean' },
      depth: { type: 'string' },
      json: { type: 'boolean' },
    },
  });
  const target = path.resolve(positionals[0] ?? '.');
  let idleMs: number;
  try {
    idleMs = parseDuration(values.idle ?? '30d');
  } catch (e) {
    fail((e as Error).message);
  }
  const projects = await doScan(target, parseDepth(values.depth), true);
  const explicit = projects.some((p) => p.root === target);
  const selected = explicit ? projects.filter((p) => p.root === target) : projects;
  const plan = planSleep(selected, {
    idleMs,
    explicit,
    includeBuildOutput: values['include-build-output'],
    allowDirty: values['allow-dirty'],
  });

  if (values.json && !values.yes) {
    console.log(JSON.stringify(plan, jsonReplacer, 2));
    return;
  }

  const total = plan.items.reduce((n, i) => n + i.reclaimableBytes, 0);
  if (plan.items.length) {
    console.log(c.bold(`${values.yes ? 'Putting to sleep' : 'Would put to sleep'}: ${plan.items.length} project(s), frees about ${formatBytes(total)}`));
    console.log(
      table(
        plan.items.map((i) => [
          '  ' + truncate(i.project.name, 40),
          formatBytes(i.reclaimableBytes),
          i.remove.map((a) => a.relPath).join(', '),
        ]),
        ['l', 'r', 'l'],
      ),
    );
  } else {
    console.log(explicit ? 'Nothing to put to sleep.' : `No idle projects (idle = no changes for ${values.idle ?? '30d'}).`);
  }

  const gitSkips = plan.skipped.filter((s) => s.code === 'git');
  const nothing = plan.skipped.filter((s) => s.code === 'nothing');
  const active = plan.skipped.filter((s) => s.code === 'active');
  if (gitSkips.length) {
    console.log(c.yellow(`\nSkipped (unsaved git work, add --allow-dirty to include):`));
    for (const s of gitSkips) console.log(`  ${truncate(s.project.name, 40)}: ${s.reason}`);
  }
  for (const s of nothing) console.log(c.dim(`${s.project.name}: ${s.reason}`));
  if (active.length) console.log(c.dim(`\n${active.length} project(s) skipped because they changed recently.`));
  const keptDeps = plan.items.flatMap((i) => i.kept.filter((k) => k.artifact.category === 'dependencies').map((k) => `${i.project.name}/${k.artifact.relPath}: ${k.reason}`));
  if (keptDeps.length) {
    console.log(c.dim('\nKept (not restorable):'));
    for (const k of keptDeps) console.log(c.dim(`  ${k}`));
  }

  if (!plan.items.length) return;
  if (!values.yes) {
    console.log(c.cyan('\nDry run: nothing was deleted. Run again with --yes to do it.'));
    return;
  }

  let freed = 0;
  let failures = 0;
  for (const item of plan.items) {
    process.stdout.write(`  ${item.project.name} ... `);
    const res = await executeSleep(item);
    freed += res.freedBytes;
    if (res.errors.length) {
      failures++;
      console.log(c.yellow(`partly (${res.errors.map((e) => `${e.artifact.relPath}: ${e.message}`).join('; ')})`));
    } else {
      console.log(c.green(`asleep, freed ${formatBytes(res.freedBytes)}`));
    }
  }
  console.log(c.bold(`\nFreed ${formatBytes(freed)}.`) + ' Wake a project with: dormant wake <project-folder>');
  if (failures) process.exitCode = 1;
}

async function cmdWake(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { all: { type: 'boolean' }, 'dry-run': { type: 'boolean' }, depth: { type: 'string' } },
  });
  const target = path.resolve(positionals[0] ?? '.');
  const projects = (await scan(target, { maxDepth: parseDepth(values.depth), measure: false, git: false })).filter((p) => p.manifest);
  const self = projects.find((p) => p.root === target);
  let toWake: Project[];
  if (self) toWake = [self];
  else if (values.all) toWake = projects;
  else if (!projects.length) {
    console.log('Nothing is asleep here.');
    return;
  } else {
    console.log(`${projects.length} sleeping project(s) under ${target}:`);
    for (const p of projects) console.log(`  ${p.name}`);
    console.log('\nWake one with "dormant wake <folder>", or all of them with --all.');
    return;
  }

  let failed = 0;
  for (const p of toWake) {
    const steps = p.manifest?.restore ?? [];
    console.log(c.bold(`\n${p.name}`) + (steps.length ? '' : c.dim(' (only caches were removed; nothing to reinstall)')));
    for (const s of steps) console.log(c.dim(`  > ${s.cwd === '.' ? '' : s.cwd + ': '}${s.command}`));
    if (values['dry-run']) continue;
    const missing = missingTools(steps);
    if (missing.length) {
      console.log(c.red(`  can't wake: ${missing.join(', ')} not found on PATH`));
      failed++;
      continue;
    }
    const res = await wakeProject(p.root, runInShell);
    if (res.ok) console.log(c.green('  awake'));
    else {
      failed++;
      console.log(c.red(`  failed: "${res.failed?.step.command}" exited with code ${res.failed?.code}. The project stays asleep; fix the error and run wake again.`));
    }
  }
  if (failed) process.exitCode = 1;
}

async function main(argv: string[]): Promise<void> {
  const [cmd, ...rest] = argv;
  switch (cmd) {
    case 'scan':
      return cmdScan(rest);
    case 'sleep':
      return cmdSleep(rest);
    case 'wake':
      return cmdWake(rest);
    case '-v':
    case '--version':
      console.log(VERSION);
      return;
    case undefined:
    case 'help':
    case '-h':
    case '--help':
      console.log(HELP);
      return;
    default:
      fail(`unknown command "${cmd}". Run "dormant --help".`);
  }
}

main(process.argv.slice(2)).catch((e: unknown) => fail(e instanceof Error ? e.message : String(e)));
