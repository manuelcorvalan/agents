#!/usr/bin/env node
// BOOT-018 CI driver (ADR-0005 migration step 9; Architect conditions C2, C3). Runs the REAL bootstrap on a
// throwaway fixture project in a fake HOME, through the shell under test, and asserts. No model calls.
//
// Usage: node ci/bootstrap-e2e.mjs <label> <shell-exe> <bash|pwsh>
//   bash: launcher bin/factory-init (sh)   pwsh: launcher bin/factory-init.cmd
// Exit 1 if any ASSERT fails. RESULT lines are evidence; they also go to $GITHUB_STEP_SUMMARY.
// Not a node --test file on purpose: it needs network, claude, opencode and npx, and takes minutes.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const [label = 'local', shellExe = 'bash', shellKind = 'bash'] = process.argv.slice(2);
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const win = process.platform === 'win32';
const T = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP || os.tmpdir(), `e2e-${label}-`));
const H = path.join(T, 'home'), P = path.join(T, 'proj');
const LOCK = JSON.parse(fs.readFileSync(path.join(REPO, 'agents', 'skills-lock.json'), 'utf8')).skills;

const results = [], failures = [];
const result = (k, v) => { const s = typeof v === 'string' ? v : JSON.stringify(v); results.push(`${k} = ${s}`); console.log(`RESULT ${label} ${k} = ${s}`); };
const assert = (ok, what) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${label} ${what}`); if (!ok) failures.push(what); return ok; };
const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];

// Fake HOME: every per-user location the tools read (POSIX + Windows), so nothing from the runner leaks in.
const env = {
  ...process.env, HOME: H, USERPROFILE: H, XDG_CONFIG_HOME: path.join(H, '.config'), XDG_DATA_HOME: path.join(H, '.local', 'share'),
  XDG_STATE_HOME: path.join(H, '.local', 'state'), XDG_CACHE_HOME: path.join(H, '.cache'),
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', OPENCODE_DISABLE_AUTOUPDATE: '1',
  ...(win ? { APPDATA: path.join(H, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(H, 'AppData', 'Local') } : {}),
};
for (const d of [H, P, env.XDG_CONFIG_HOME, env.XDG_DATA_HOME, env.XDG_STATE_HOME, env.XDG_CACHE_HOME, env.APPDATA, env.LOCALAPPDATA].filter(Boolean)) fs.mkdirSync(d, { recursive: true });
// Git reads HOME/.gitconfig: file-protocol submodules, an identity, and the Windows checkout settings of BOOT-000.
fs.writeFileSync(path.join(H, '.gitconfig'), `[user]\n\tname = ci\n\temail = ci@example.invalid\n[protocol "file"]\n\tallow = always\n[init]\n\tdefaultBranch = main\n${win ? '[core]\n\tautocrlf = true\n\tsymlinks = false\n' : ''}`);

function run(cmd, args, { cwd = P, timeout = 600000, quiet = false, e = env } = {}) {
  const t0 = Date.now();
  const r = spawnSync(cmd, args, { cwd, env: e, encoding: 'utf8', timeout, windowsHide: true, shell: false });
  const out = `${r.stdout || ''}${r.stderr || ''}`;
  const ms = Date.now() - t0;
  if (!quiet) console.log(`\n$ ${cmd} ${args.join(' ')}  [rc=${r.status} ${ms}ms${r.error ? ` err=${r.error.code || r.error.message}` : ''}]\n${out.slice(-4000)}`);
  return { ...r, out, ms };
}
// npm/npx/claude/opencode are .cmd shims on Windows: run them through cmd.exe there.
const tool = (name, args, o) => win ? run(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', [name, ...args].map((a) => (/[\s&|<>^]/.test(a) ? `"${a}"` : a)).join(' ')], o) : run(name, args, o);

// The launcher under test, invoked by the shell under test (bash -> sh launcher, pwsh -> .cmd launcher).
const launcher = (args, o) => shellKind === 'pwsh'
  ? run(shellExe, ['-NoProfile', '-NonInteractive', '-Command', `& .\\.factory\\bin\\factory-init.cmd ${args.map((a) => `'${a}'`).join(' ')}; exit $LASTEXITCODE`], o)
  : run(shellExe, ['-c', './.factory/bin/factory-init "$@"', 'factory-init', ...args], o);
// The documented bootstrap command (README / ADR-0005), also typed into the shell under test.
const nodeInit = (args, o) => shellKind === 'pwsh'
  ? run(shellExe, ['-NoProfile', '-NonInteractive', '-Command', `node .factory/bin/factory-init.mjs ${args.map((a) => `'${a}'`).join(' ')}; exit $LASTEXITCODE`], o)
  : run(shellExe, ['-c', 'node .factory/bin/factory-init.mjs "$@"', 'factory-init', ...args], o);

// --check output -> { section: [lines] }
function sections(out) {
  const s = {}; let cur = null;
  for (const l of out.split(/\r?\n/)) {
    const m = /^== (.+) ==$/.exec(l);
    if (m) { cur = m[1]; s[cur] = []; } else if (cur && l && !l.startsWith('  ') && !l.startsWith('check:')) s[cur].push(l);
  }
  return s;
}
// A fresh fake HOME has none of the per-machine skills the lock pins from outside the factory (Claude built-ins,
// marketplace plugins). Only those exact `MISSING <name>` lines are tolerated; any DRIFT, any vendored/github skill
// and every other section must be clean. The check itself runs unmodified.
const ENV_ONLY = new Set(Object.entries(LOCK).filter(([, v]) => ['builtin', 'plugin'].includes(v.sourceType)).map(([k]) => k));
function hardFailures(out) {
  const bad = [];
  for (const [sec, lines] of Object.entries(sections(out))) {
    for (const l of lines) {
      if (/^(OK|WARN|SKIP|summary:)/.test(l)) continue;
      const m = /^MISSING (\S+) \(no installed SKILL\.md found\)$/.exec(l);
      if (sec === 'skills' && m && ENV_ONLY.has(m[1])) continue;
      bad.push(`${sec}: ${l}`);
    }
  }
  return bad;
}

try {
  // ---------- fixture: project with the factory as git submodule .factory (file protocol) ----------
  run('git', ['init', '-q']);
  fs.writeFileSync(path.join(P, 'README.md'), '# fixture\n');
  run('git', ['add', 'README.md']);
  run('git', ['commit', '-qm', 'init']);
  const sub = run('git', ['submodule', 'add', '-q', REPO, '.factory']);
  assert(sub.status === 0, 'git submodule add .factory (file protocol)');
  run('git', ['commit', '-qm', 'add factory']);
  result('factory_sha', run('git', ['-C', '.factory', 'rev-parse', 'HEAD'], { quiet: true }).stdout.trim());
  if (win) {
    // Evidence only (unit-test failure "factorySha is nogit" on Windows): %TEMP% has an 8.3 short name; JS realpath keeps it, git prints the long one.
    const g = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-83-'));
    run('git', ['init', '-q', g], { quiet: true });
    const top = run('git', ['-C', g, 'rev-parse', '--show-toplevel'], { quiet: true }).stdout.trim();
    result('win_tmp_realpath', { tmpdir: os.tmpdir(), js: fs.realpathSync(g), native: fs.realpathSync.native(g), git: top, jsEqualsGit: fs.realpathSync(top) === fs.realpathSync(g), nativeEqualsGit: fs.realpathSync.native(top) === fs.realpathSync.native(g) });
  }
  if (win) result('factory_eol_pm_md', fs.readFileSync(path.join(P, '.factory', 'agents', 'pm.md'), 'latin1').includes('\r\n') ? 'crlf' : 'lf');

  // ---------- --sync (explicit, real) then --check x3 (C2: codegraph initialize after pre-warm) ----------
  const s1 = nodeInit(['--sync', '.']);
  assert(s1.status === 0, `--sync exits 0 (got ${s1.status})`);
  let cgPass = 0;
  const cgMs = [];
  for (let i = 1; i <= 3; i++) {
    const c = launcher(['--check', '.']);
    const hard = hardFailures(c.out);
    const envOnly = (sections(c.out).skills || []).filter((l) => l.startsWith('MISSING')).map((l) => l.split(' ')[1]);
    if (i === 1) result('check_env_only_missing', envOnly);
    assert(hard.length === 0, `--check #${i} has no failures besides env-only skills (${hard.join(' | ') || 'none'})`);
    // rc 1 is expected only because of the tolerated lines; rc must be 0 when there are none.
    assert(c.status === (envOnly.length ? 1 : 0), `--check #${i} exit code consistent (rc=${c.status}, env-only=${envOnly.length})`);
    const cg = /^OK codegraph \S+ MCP initialize answered in (\d+) ms/m.exec(c.out);
    if (cg) { cgPass++; cgMs.push(+cg[1]); }
    else result(`codegraph_probe_${i}`, (c.out.match(/^WARN CODEGRAPH.*$/m) || ['no codegraph line'])[0]);
  }
  result('C2_codegraph_initialize_pass', `${cgPass}/3 ms=${JSON.stringify(cgMs)}`);
  // ADR-0005 C2: the npm i -g fallback becomes the default if it fails in more than 1 of 3 runs.
  assert(cgPass >= 2, `C2 codegraph initialize probe passes >= 2/3 (got ${cgPass}/3)`);

  // ---------- hook no-op timing (SessionStart hook, real path) + pm-context length ----------
  const hookEnv = { ...env, CLAUDE_PROJECT_DIR: P, CLAUDE_PLUGIN_ROOT: path.join(P, '.factory') };
  const manifest = path.join(P, '.opencode', '.factory-manifest.json');
  const before = fs.statSync(manifest).mtimeMs;
  const times = [];
  let last;
  for (let i = 0; i < 5; i++) {
    last = run(process.execPath, [path.join(P, '.factory', 'claude', 'hooks', 'session-start.mjs')], { e: hookEnv, quiet: true });
    times.push(last.ms);
  }
  result('hook_noop_ms', `median=${median(times)} all=${JSON.stringify(times)}`);
  assert(median(times) < 1000, `hook no-op median < 1000 ms (got ${median(times)})`);
  assert(last.status === 0 && !(last.stderr || '').trim(), `hook no-op: exit 0, no stderr (stderr: ${(last.stderr || '').trim().slice(0, 200) || 'none'})`);
  assert(fs.statSync(manifest).mtimeMs === before, 'hook no-op wrote nothing (manifest untouched)');
  const pmc = fs.readFileSync(path.join(P, '.factory', 'claude', 'pm-context.md'), 'utf8');
  let ctx = '';
  try { ctx = JSON.parse(last.stdout).hookSpecificOutput.additionalContext; } catch { /* asserted below */ }
  result('pm_context_chars', `file=${pmc.length} additionalContext=${ctx.length}`);
  assert(pmc.length < 10000, `claude/pm-context.md < 10,000 chars (got ${pmc.length})`);
  assert(ctx.length > 0 && ctx.length < 10000, `SessionStart additionalContext 1..9,999 chars (got ${ctx.length})`);

  // ---------- injected drift: an owned file edited -> --check exits 1 with MODIFIED ----------
  const owned = Object.keys(JSON.parse(fs.readFileSync(manifest, 'utf8')).files).find((r) => r.startsWith('.opencode/agents/'));
  const op = path.join(P, ...owned.split('/'));
  const orig = fs.readFileSync(op);
  fs.appendFileSync(op, '\ninjected drift\n');
  const d = launcher(['--check', '.']);
  assert(d.status === 1 && hardFailures(d.out).includes(`manifest: MODIFIED ${owned}`), `injected drift in ${owned}: --check exits 1 with MODIFIED (rc=${d.status})`);
  fs.writeFileSync(op, orig);
  const d2 = launcher(['--check', '.'], { quiet: true });
  assert(hardFailures(d2.out).length === 0, 'drift reverted: --check clean again');

  // ---------- C3: OpenCode loads the synced config (npx codegraph MCP, vendored caveman + rtk.ts). No model call ----------
  const ocv = tool('opencode', ['--version'], { quiet: true });
  result('opencode_version', ocv.out.trim().split(/\r?\n/).pop());
  // `opencode mcp list` / `debug agents` exit before a cold npx server answers, so run a real server, let it
  // load the project, then poll GET /api/mcp until codegraph leaves the pending state.
  const port = String(40000 + Math.floor(Math.random() * 20000)), S = `http://127.0.0.1:${port}`;
  const ocEnv = { ...env, OPENCODE_PASSWORD: 'ci-only' };
  const srv = spawn(win ? (process.env.ComSpec || 'cmd.exe') : 'opencode', win ? ['/d', '/s', '/c', `opencode serve --hostname 127.0.0.1 --port ${port}`] : ['serve', '--hostname', '127.0.0.1', '--port', port],
    { cwd: P, env: ocEnv, stdio: 'ignore', windowsHide: true, detached: !win });
  let cg = null;
  try {
    const t0 = Date.now();
    tool('opencode', ['debug', 'agents', '--server', S], { e: ocEnv, quiet: true }); // also waits for the server to answer
    for (let i = 0; i < 18 && !cg; i++) {
      const r = tool('opencode', ['api', '--server', S, 'mcp.list'], { e: ocEnv, quiet: true, timeout: 60000 });
      let data = [];
      try { data = JSON.parse(r.stdout).data; } catch { /* server not up yet */ }
      const s = data.find((x) => x.name === 'codegraph')?.status;
      if (s && !/pending|connecting/.test(s.status)) cg = { ...s, error: s.error?.slice(0, 300), ms: Date.now() - t0 };
      else await sleep(5000);
    }
  } finally {
    if (win) spawnSync('taskkill', ['/pid', String(srv.pid), '/T', '/F'], { stdio: 'ignore' }); else try { process.kill(-srv.pid); } catch { /* gone */ }
  }
  result('C3_opencode_mcp_codegraph', cg ?? 'no status within 90 s');
  assert(cg?.status === 'connected', 'C3 OpenCode: npx codegraph MCP connected');
  const ag = tool('opencode', ['debug', 'agents', '--standalone', '--print-logs', '--log-level', 'debug'], { timeout: 300000 });
  const loaded = (re) => ag.out.split(/\r?\n/).some((l) => /loading plugin/.test(l) && re.test(l.replaceAll('\\\\', '/').replaceAll('\\', '/')));
  const plugins = { caveman: loaded(/\.opencode\/plugins\/caveman\//), rtk: loaded(/\.opencode\/plugins\/rtk\.ts/), 'factory-sync': loaded(/\.opencode\/plugins\/factory-sync\.js/) };
  result('C3_opencode_plugins_loaded', plugins);
  const pluginErr = ag.out.split(/\r?\n/).filter((l) => /level=ERROR/.test(l) && /plugin/i.test(l)).slice(0, 5);
  if (pluginErr.length) result('opencode_plugin_errors', pluginErr);
  assert(!pluginErr.length, 'OpenCode logs no plugin ERROR lines');
  for (const [k, v] of Object.entries(plugins)) assert(v, `C3 OpenCode loads vendored plugin ${k}`);
  assert(ag.status === 0, `opencode debug agents exits 0 (got ${ag.status})`);

  // ---------- --install-tools into the fake HOME (real download + sha256 vs tools.lock.json and checksums.txt) ----------
  const it = launcher(['--install-tools']);
  assert(it.status === 0 && /^OK \S+ sha256 [0-9a-f]{64} \(matches tools\.lock\.json and checksums\.txt\)/m.test(it.out), `--install-tools downloads + verifies rtk-oss (rc=${it.status})`);
  const dest = win ? path.join(env.LOCALAPPDATA, 'Programs', 'rtk', 'rtk.exe') : path.join(H, '.local', 'bin', 'rtk');
  const rv = run(dest, ['--version'], { quiet: true });
  result('rtk_installed', `${dest} -> ${(rv.stdout || rv.error?.message || '').trim()}`);
  assert(rv.status === 0 && rv.stdout.includes('1.3.0'), 'installed rtk reports pinned 1.3.0');
  const it2 = launcher(['--install-tools'], { quiet: true });
  assert(it2.status === 0 && /already installed/.test(it2.out), '--install-tools idempotent (already installed)');
} catch (e) {
  assert(false, `driver error: ${e.stack || e.message}`);
}

const summary = [`### ${label}`, '', ...results.map((r) => `- ${r}`), '', failures.length ? `**FAILED (${failures.length})**: ${failures.join('; ')}` : '**all assertions passed**', ''].join('\n');
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
console.log(`\n${summary}\nTMP ${T}`);
process.exitCode = failures.length ? 1 : 0;
