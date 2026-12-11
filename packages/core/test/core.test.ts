import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import {
  commandExists,
  DAY_MS,
  executeSleep,
  formatBytes,
  parseDuration,
  planSleep,
  readManifest,
  scan,
  wakeProject,
  type Project,
  type RestoreStep,
} from '../src/index.ts';

const temps: string[] = [];
after(async () => {
  await Promise.all(temps.map((t) => fs.rm(t, { recursive: true, force: true })));
});

async function tmp(): Promise<string> {
  const d = await fs.mkdtemp(path.join(os.tmpdir(), 'dormant-test-'));
  temps.push(d);
  return d;
}

async function put(base: string, rel: string, content = 'x'): Promise<void> {
  const p = path.join(base, rel);
  await fs.mkdir(path.dirname(p), { recursive: true });
  await fs.writeFile(p, content);
}

/** Make every file under `dir` look `days` old. */
async function age(dir: string, days: number): Promise<void> {
  const t = new Date(Date.now() - days * DAY_MS);
  for (const e of await fs.readdir(dir, { withFileTypes: true, recursive: true })) {
    if (e.isFile()) await fs.utimes(path.join(e.parentPath, e.name), t, t);
  }
}

const rels = (p: Project) => p.artifacts.map((a) => a.relPath);
const find = (ps: Project[], name: string) => {
  const p = ps.find((x) => x.name === name);
  assert.ok(p, `project ${name} not found in ${ps.map((x) => x.name).join(', ')}`);
  return p;
};

describe('utils', () => {
  it('parses durations', () => {
    assert.equal(parseDuration('30d'), 30 * DAY_MS);
    assert.equal(parseDuration('2w'), 14 * DAY_MS);
    assert.equal(parseDuration('3m'), 90 * DAY_MS);
    assert.equal(parseDuration('45'), 45 * DAY_MS);
    assert.throws(() => parseDuration('soon'));
  });
  it('formats bytes', () => {
    assert.equal(formatBytes(512), '512 B');
    assert.equal(formatBytes(1536), '1.5 KB');
    assert.equal(formatBytes(5 * 1024 ** 3), '5.0 GB');
  });
});

describe('scan', () => {
  it('finds a pnpm project with node_modules, caches and build output', async () => {
    const base = await tmp();
    await put(base, 'web/package.json', '{"name":"web"}');
    await put(base, 'web/pnpm-lock.yaml');
    await put(base, 'web/src/index.ts');
    await put(base, 'web/node_modules/react/index.js', 'x'.repeat(2000));
    await put(base, 'web/.next/cache/a.txt');
    await put(base, 'web/dist/app.js');
    await put(base, 'web/src/build/keep-me.ts'); // "build" deeper than the root is source, not output

    const [web, ...rest] = await scan(base, { git: false });
    assert.equal(rest.length, 0);
    assert.ok(web);
    assert.equal(web.name, 'web');
    assert.deepEqual(web.kinds, ['node']);
    assert.equal(web.node?.packageManager, 'pnpm');
    assert.deepEqual(rels(web), ['.next', 'dist', 'node_modules']);
    const nm = web.artifacts.find((a) => a.relPath === 'node_modules');
    assert.equal(nm?.category, 'dependencies');
    assert.deepEqual(nm?.restore, [{ cwd: '.', command: 'pnpm install --frozen-lockfile' }]);
    assert.ok((nm?.bytes ?? 0) >= 2000);
    assert.ok(web.lastActivity);
  });

  it('keeps node_modules when there is no lockfile', async () => {
    const base = await tmp();
    await put(base, 'app/package.json', '{}');
    await put(base, 'app/node_modules/a/index.js');
    await put(base, 'app/.next/x');
    const projects = await scan(base, { git: false });
    const plan = planSleep(projects, { explicit: true });
    assert.deepEqual(plan.items[0]?.remove.map((a) => a.relPath), ['.next']);
    assert.match(plan.items[0]?.kept[0]?.reason ?? '', /no lockfile/);
  });

  it('treats a pnpm workspace as one project', async () => {
    const base = await tmp();
    await put(base, 'mono/package.json', '{"name":"mono"}');
    await put(base, 'mono/pnpm-workspace.yaml', "packages:\n  - 'apps/*'\n");
    await put(base, 'mono/pnpm-lock.yaml');
    await put(base, 'mono/node_modules/.pnpm/a.js');
    await put(base, 'mono/apps/web/package.json', '{"name":"web"}');
    await put(base, 'mono/apps/web/node_modules/x/i.js');
    await put(base, 'mono/apps/web/.next/x');
    const projects = await scan(base, { git: false });
    assert.equal(projects.length, 1);
    assert.deepEqual(rels(projects[0] as Project), ['apps/web/.next', 'apps/web/node_modules', 'node_modules']);
  });

  it('keeps a nested project separate when the parent is not a workspace', async () => {
    const base = await tmp();
    await put(base, 'site/package.json', '{}');
    await put(base, 'site/pnpm-lock.yaml');
    await put(base, 'site/pnpm-workspace.yaml', 'allowBuilds:\n  esbuild: true\n'); // settings only, not a workspace
    await put(base, 'site/functions/package.json', '{}');
    await put(base, 'site/functions/package-lock.json');
    await put(base, 'site/functions/node_modules/a.js');
    const projects = await scan(base, { git: false });
    assert.deepEqual(projects.map((p) => p.name).sort(), ['site', path.join('site', 'functions')].sort());
    const fn = find(projects, path.join('site', 'functions'));
    assert.deepEqual(fn.artifacts[0]?.restore, [{ cwd: '.', command: 'npm ci' }]);
  });

  it('finds a Python venv with any folder name and __pycache__ at any depth', async () => {
    const base = await tmp();
    await put(base, 'ml/requirements.txt', 'numpy\n');
    await put(base, 'ml/main.py');
    await put(base, 'ml/my-env/pyvenv.cfg', 'home = C:\\Python310\nversion = 3.10.11\n');
    await put(base, 'ml/my-env/Lib/site.py');
    await put(base, 'ml/pkg/sub/__pycache__/m.pyc');
    const [ml] = await scan(base, { git: false });
    assert.ok(ml);
    assert.deepEqual(rels(ml), ['my-env', 'pkg/sub/__pycache__']);
    const venv = ml.artifacts.find((a) => a.relPath === 'my-env');
    assert.equal(venv?.category, 'dependencies');
    const cmds = venv?.restore?.map((s) => s.command).join(' | ') ?? '';
    assert.match(cmds, /my-env/);
    assert.match(cmds, /requirements\.txt/);
    if (commandExists('uv')) assert.match(cmds, /--python 3\.10/);
  });

  it('treats Gradle modules as part of the Gradle project', async () => {
    const base = await tmp();
    await put(base, 'android/settings.gradle.kts');
    await put(base, 'android/build.gradle.kts');
    await put(base, 'android/.gradle/cache.bin');
    await put(base, 'android/app/build.gradle.kts');
    await put(base, 'android/app/build/outputs/app.apk');
    await put(base, 'android/app/src/main/Main.kt');
    const projects = await scan(base, { git: false });
    assert.equal(projects.length, 1);
    const p = projects[0] as Project;
    assert.deepEqual(rels(p), ['.gradle', 'app/build']);
    const plan = planSleep(projects, { explicit: true });
    assert.deepEqual(plan.items[0]?.remove.map((a) => a.relPath), ['.gradle'], 'gradle build output is kept by default');
    const withOutput = planSleep(projects, { explicit: true, includeBuildOutput: true });
    assert.deepEqual(withOutput.items[0]?.remove.map((a) => a.relPath), ['.gradle', 'app/build']);
  });
});

describe('sleep and wake', () => {
  it('only picks idle projects', async () => {
    const base = await tmp();
    for (const name of ['old', 'fresh']) {
      await put(base, `${name}/package.json`, '{}');
      await put(base, `${name}/package-lock.json`);
      await put(base, `${name}/index.js`);
      await put(base, `${name}/node_modules/a.js`);
    }
    await age(path.join(base, 'old'), 60);
    const projects = await scan(base, { git: false });
    const plan = planSleep(projects, { idleMs: 30 * DAY_MS });
    assert.deepEqual(plan.items.map((i) => i.project.name), ['old']);
    assert.equal(plan.skipped[0]?.code, 'active');
    assert.equal(plan.skipped[0]?.project.name, 'fresh');
  });

  it('removes folders, writes a manifest, and wakes up again', async () => {
    const base = await tmp();
    const root = path.join(base, 'app');
    await put(base, 'app/package.json', '{}');
    await put(base, 'app/pnpm-lock.yaml');
    await put(base, 'app/node_modules/react/index.js', 'x'.repeat(5000));
    await put(base, 'app/.turbo/cache.bin');

    const plan = planSleep(await scan(base, { git: false }), { explicit: true });
    const item = plan.items[0];
    assert.ok(item);
    const res = await executeSleep(item);
    assert.equal(res.errors.length, 0);
    assert.ok(res.freedBytes >= 5000);
    await assert.rejects(fs.access(path.join(root, 'node_modules')));
    await assert.rejects(fs.access(path.join(root, '.turbo')));

    const manifest = await readManifest(root);
    assert.equal(manifest?.removed.length, 2);
    assert.deepEqual(manifest?.restore, [{ cwd: '.', command: 'pnpm install --frozen-lockfile' }]);

    const [asleep] = await scan(base, { git: false });
    assert.equal(asleep?.sleeping, true);

    // a failing step keeps the project asleep
    const failed = await wakeProject(root, async () => 1);
    assert.equal(failed.ok, false);
    assert.ok(await readManifest(root));

    const ran: RestoreStep[] = [];
    const woke = await wakeProject(root, async (step, cwd) => {
      ran.push(step);
      assert.equal(cwd, root);
      await put(root, 'node_modules/react/index.js'); // pretend the install worked
      return 0;
    });
    assert.equal(woke.ok, true);
    assert.deepEqual(ran.map((s) => s.command), ['pnpm install --frozen-lockfile']);
    assert.equal(await readManifest(root), null);
  });
});

describe('git safety', { skip: !commandExists('git') && 'git not installed' }, () => {
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, stdio: 'pipe' });

  it('skips projects with uncommitted or never-pushed work unless allowed', async () => {
    const base = await tmp();
    const root = path.join(base, 'repo');
    await put(base, 'repo/package.json', '{}');
    await put(base, 'repo/package-lock.json');
    await put(base, 'repo/.gitignore', 'node_modules\n');
    await put(base, 'repo/node_modules/a.js');
    git(root, 'init', '-q', '-b', 'main');
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', 'init');

    let [p] = await scan(base);
    assert.equal(p?.git.state, 'repo');
    let plan = planSleep([p as Project], { explicit: true });
    assert.equal(plan.skipped[0]?.code, 'git');
    assert.match(plan.skipped[0]?.reason ?? '', /never pushed/);

    await put(base, 'repo/notes.txt', 'wip');
    [p] = await scan(base);
    plan = planSleep([p as Project], { explicit: true });
    assert.match(plan.skipped[0]?.reason ?? '', /1 uncommitted change/);

    plan = planSleep([p as Project], { explicit: true, allowDirty: true });
    assert.ok(plan.items[0]);
    await executeSleep(plan.items[0]);

    // the manifest must not show up as a change
    const status = execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' });
    assert.doesNotMatch(status, /\.dormant\.json/);
    [p] = await scan(base);
    assert.equal(p?.git.state === 'repo' && p.git.dirtyFiles, 1);
  });
});
