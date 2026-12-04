// Tests for bin/factory-init.mjs. Run: node --test bin/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  parseArgs, sha256, hashMatches, readManifest, plan, factorySha, parseVersion, cmpVersion, checkTools, checkManifest, checkSkills, checkVendored, q, MANIFEST,
  GITIGNORE_LINES, CODEGRAPH_PIN, checkClaude, checkCodegraph, installTools, which, manifestText, exec, mcpProbe, globalRtkHook,
  checkGlobal, globalDir, globalPlan, GLOBAL_MANIFEST, renderOwned,
} from './factory-init.mjs';
import http from 'node:http';

const BIN = path.dirname(fileURLToPath(import.meta.url));
// Windows env keys are case-insensitive but a copied object is not: reuse the existing PATH key ('Path').
const PATH_KEY = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
const LF = 'line one\nline two\n';
const LF_SHA = sha256(Buffer.from(LF));

function write(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

// Stub claude/npx (first on PATH for every CLI run: explicit --sync calls them, BOOT-005). One log line per
// call: "<name> <args> @ <cwd>" (cwd POSIX only). STUB_FAIL=<name> makes that stub exit 1. A `serve` call
// answers like an MCP server, for the --check initialize probe.
function stubBin(root, names = ['claude', 'npx']) {
  const bin = path.join(root, 'stub-bin'), log = path.join(root, 'stub.log');
  const mcp = '{"jsonrpc":"2.0","id":1,"result":{}}';
  for (const n of names) {
    if (process.platform === 'win32') {
      write(path.join(bin, `${n}.cmd`), `@echo ${n} %*>>"${log}"\r\n@if "%STUB_FAIL%"=="${n}" exit /b 1\r\n@echo %* | findstr /C:"serve" >nul && echo ${mcp}\r\n@exit /b 0\r\n`);
    } else {
      write(path.join(bin, n), `#!/bin/sh\necho "${n} $* @ $PWD" >> ${q(log)}\n[ "$STUB_FAIL" = "${n}" ] && exit 1\ncase "$*" in *serve*) echo '${mcp}';; esac\nexit 0\n`);
      fs.chmodSync(path.join(bin, n), 0o755);
    }
  }
  return { bin, log, calls: () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split(/\r?\n/).filter(Boolean) : []) };
}

// Temp factory (script + python verifier copied in), fake HOME, synced project.
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-init-'));
  const fac = path.join(root, 'factory'), prj = path.join(root, 'project'), home = path.join(root, 'home');
  const oc = path.join(root, 'oc-skills');
  write(path.join(fac, 'bin', 'factory-init.mjs'), fs.readFileSync(path.join(BIN, 'factory-init.mjs')));
  write(path.join(fac, 'bin', 'skills-verify'), fs.readFileSync(path.join(BIN, 'skills-verify')));
  write(path.join(fac, 'tools.lock.json'), JSON.stringify({ tools: { node: { required: true, min: '22.0.0' }, rtk: { required: false, version: '1.3.0' } } }));
  write(path.join(fac, 'agents', 'pm.md'), 'pm\n');
  write(path.join(fac, 'commands', 'c.md'), 'c\n');
  write(path.join(fac, 'opencode.json'), '{}\n');
  const skill = (dir, name, body) => write(path.join(dir, name, 'SKILL.md'), body);
  const good = (body) => ({ source: 'x/y', sourceType: 'github', skillPath: 'skills/s/SKILL.md', computedHash: sha256(Buffer.from(body)) });
  skill(oc, 's-ok', 'ok\n');
  skill(oc, 's-drift', 'edited\n');
  skill(oc, 's-shadow', 'shadow edited\n'); // stale user copy: the factory copy is verified, user copy warns
  skill(path.join(fac, '.opencode', 'skills'), 's-shadow', 'shadow\n');
  skill(path.join(fac, '.opencode', 'skills'), 's-fac', 'fac\n');
  skill(path.join(home, '.claude', 'plugins', 'marketplaces', 'm1', 'skills'), 's-mkt', 'mkt\n');
  skill(path.join(home, '.claude', 'plugins', 'marketplaces', '.hidden', 'skills'), 's-hidden', 'hidden\n');
  skill(path.join(home, '.claude', 'skills', 'synced', 'x'), 's-sync', 'sync\n');
  const skills = {
    's-ok': good('ok\n'), 's-drift': good('ok\n'), 's-shadow': good('shadow\n'), 's-fac': good('fac\n'),
    's-mkt': good('mkt\n'), 's-hidden': good('hidden\n'), 's-sync': good('sync\n'), 's-missing': good('m\n'),
    's-skip': { source: 'opencode', sourceType: 'builtin', skillPath: null, computedHash: null },
  };
  write(path.join(fac, 'agents', 'skills-lock.json'), JSON.stringify({ version: 1, skills }));
  // Synced project: copies + manifest, as --sync would leave it.
  const files = {};
  for (const [rel, src] of Object.entries(plan(fac))) {
    const buf = fs.readFileSync(src);
    write(path.join(prj, ...rel.split('/')), buf);
    files[rel] = sha256(buf);
  }
  write(path.join(prj, MANIFEST), JSON.stringify({ factorySha: factorySha(fac), files }));
  const stub = stubBin(root);
  // XDG_CONFIG_HOME/OPENCODE_CONFIG_DIR pinned into the fake HOME: --check/--sync --global must never see the real ones.
  const env = { ...process.env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: path.join(home, '.config'), OPENCODE_CONFIG_DIR: '', OPENCODE_SKILLS_DIR: oc, [PATH_KEY]: `${stub.bin}${path.delimiter}${process.env[PATH_KEY]}` };
  return { root, fac, prj, home, oc, env, stub, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

const run = (f, args) => spawnSync(process.execPath, [path.join(f.fac, 'bin', 'factory-init.mjs'), ...args], { encoding: 'utf8', env: f.env });

function treeHash(dir) {
  const out = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const p = path.join(d, e.name);
      const st = fs.statSync(p);
      if (e.isDirectory()) { out.push(`D ${p} ${st.mtimeMs}`); walk(p); }
      else out.push(`F ${p} ${st.mtimeMs} ${sha256(fs.readFileSync(p))}`);
    }
  };
  walk(dir);
  return sha256(out.join('\n'));
}

const section = (stdout, name) => {
  const lines = stdout.split('\n');
  const start = lines.indexOf(`== ${name} ==`);
  const end = lines.findIndex((l, i) => i > start && l.startsWith('=='));
  return lines.slice(start + 1, end < 0 ? undefined : end);
};
const statusLines = (lines) => lines.filter((l) => /^(OK|SKIP|MISSING|DRIFT) /.test(l) || l.startsWith('summary:'));

test('parseArgs', () => {
  assert.deepEqual(parseArgs(['--check']), { mode: '--check', project: path.resolve('.'), hook: false, force: false, global: false, error: null });
  assert.equal(parseArgs(['--check', 'p']).project, path.resolve('p'));
  assert.equal(parseArgs(['p', '--check']).project, path.resolve('p'));
  assert.equal(parseArgs(['--help']).mode, '--help');
  assert.equal(parseArgs(['-h', '--bogus']).mode, '--help');
  assert.match(parseArgs([]).error, /missing mode/);
  assert.match(parseArgs(['p']).error, /missing mode/);
  assert.match(parseArgs(['--check', '--bogus']).error, /unknown option/);
  assert.equal(parseArgs(['--sync', '--global']).global, true);
  assert.equal(parseArgs(['--sync', '--global']).error, null);
  for (const m of ['--check', '--install-tools']) assert.match(parseArgs([m, '--global']).error, /--global is only valid with --sync/);
  assert.match(parseArgs(['--sync', '--global', '--hook']).error, /never run by a hook/);
  assert.match(parseArgs(['--sync', '--global', 'p']).error, /takes no project/);
  assert.equal(parseArgs(['--install-tools']).mode, '--install-tools');
  assert.match(parseArgs(['--install-tools', '--hook']).error, /--hook is only valid with --sync/);
  assert.equal(parseArgs(['--hook', '--sync']).hook, true);
  assert.equal(parseArgs(['--install-tools', '--force']).force, true);
  for (const m of ['--check', '--sync']) assert.match(parseArgs([m, '--force']).error, /--force is only valid with --install-tools/);
  assert.equal(parseArgs(['--sync', 'p', '--hook']).error, null);
  for (const a of [['--hook'], ['--check', '--hook'], ['--hook', 'p']]) assert.ok(parseArgs(a).error, a.join(' '));
  assert.match(parseArgs(['--check', '--check']).error, /only one mode/);
  assert.match(parseArgs(['--check', 'a', 'b']).error, /unexpected argument/);
});

test('sha256 and LF/CRLF hash compare', () => {
  assert.equal(sha256('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.ok(hashMatches(Buffer.from(LF), LF_SHA));
  assert.ok(hashMatches(Buffer.from(LF.replaceAll('\n', '\r\n')), LF_SHA));
  assert.ok(!hashMatches(Buffer.from('line one\nline 2\n'), LF_SHA));
  // Spike fixtures: same LF hash on LF and CRLF checkouts.
  for (const d of ['eol', 'eol-lf']) {
    const p = path.join(BIN, '..', 'spike', 'fixtures', d, 'plain.txt');
    if (fs.existsSync(p)) assert.ok(hashMatches(fs.readFileSync(p), LF_SHA), p);
  }
});

test('versions', () => {
  assert.deepEqual(parseVersion('rtk 1.3.0'), [1, 3, 0]);
  assert.deepEqual(parseVersion('v22.11.0'), [22, 11, 0]);
  assert.deepEqual(parseVersion('git version 2.43.0.windows.1'), [2, 43, 0]);
  assert.equal(parseVersion('nope'), null);
  assert.equal(cmpVersion([1, 2, 0], [1, 3, 0]), -1);
  assert.equal(cmpVersion([1, 3, 0], [1, 3, 0]), 0);
  assert.equal(cmpVersion([22, 0, 0], [9, 9, 9]), 1);
});

test('checkTools: required fails, optional warns, pins compared', () => {
  const f = fixture();
  try {
    write(path.join(f.fac, 'tools.lock.json'), JSON.stringify({ tools: {
      node: { required: true, min: '22.0.0' }, git: { required: true }, rtk: { required: false, version: '1.3.0' },
    } }));
    const levels = (probe) => Object.fromEntries(checkTools(f.fac, probe).map((i) => [i.line.split(' ')[1], i.level]));
    assert.deepEqual(levels((c) => (c === 'git' ? 'git version 2.40.0' : 'rtk 1.3.0')), { node: 'ok', git: 'ok', rtk: 'ok' });
    assert.deepEqual(levels(() => null), { node: 'ok', git: 'fail', rtk: 'warn' });
    assert.deepEqual(levels((c) => (c === 'git' ? 'git version 2.40.0' : 'rtk 1.2.0')), { node: 'ok', git: 'ok', rtk: 'warn' });
    const missing = checkTools(f.fac, () => null).find((i) => i.line.includes('rtk'));
    assert.match(missing.fix, /--install-tools/);
  } finally { f.cleanup(); }
});

test('readManifest', () => {
  const f = fixture();
  try {
    assert.equal(typeof readManifest(f.prj).files, 'object');
    fs.writeFileSync(path.join(f.prj, MANIFEST), '{not json');
    assert.equal(readManifest(f.prj), null);
    fs.rmSync(path.join(f.prj, MANIFEST));
    assert.equal(readManifest(f.prj), null);
  } finally { f.cleanup(); }
});

test('CLI usage errors exit 2', () => {
  const f = fixture();
  try {
    for (const args of [[], ['--check', '--install-tools'], ['--check', path.join(f.root, 'nope')]]) {
      const r = run(f, args);
      assert.equal(r.status, 2, args.join(' '));
      assert.match(r.stderr, /factory-init:/);
    }
    assert.equal(run(f, ['--help']).status, 0);
  } finally { f.cleanup(); }
});

test('CLI usage errors with --hook: one stderr line, exit 0', () => {
  const f = fixture();
  try {
    for (const args of [['--hook', f.prj], ['--check', '--hook'], ['--install-tools', '--hook'], ['--sync', '--hook', '--bogus'], ['--sync', '--hook', 'a', 'b'], ['--sync', '--global', '--hook'], ['--hook', '--global', '--sync']]) {
      const r = run(f, args);
      assert.equal(r.status, 0, args.join(' '));
      assert.equal(r.stdout, '', args.join(' '));
      assert.match(r.stderr, /^factory-init: .+\n$/, args.join(' '));
      assert.equal(r.stderr.trimEnd().split('\n').length, 1, r.stderr);
    }
  } finally { f.cleanup(); }
});

test('--check performs no writes (tree hash identical) and reports drift', () => {
  const f = fixture();
  try {
    // Make the project drift in every manifest way.
    fs.writeFileSync(path.join(f.prj, '.opencode', 'agents', 'pm.md'), 'user edit\n');
    fs.rmSync(path.join(f.prj, '.opencode', 'commands', 'c.md'));
    fs.writeFileSync(path.join(f.fac, 'opencode.json'), '{"changed":true}\n');
    const before = treeHash(f.root);
    const r = run(f, ['--check', f.prj]);
    assert.equal(treeHash(f.root), before, 'check must not write');
    assert.equal(r.status, 1, r.stdout + r.stderr);
    const m = section(r.stdout, 'manifest').join('\n');
    assert.match(m, /MODIFIED \.opencode\/agents\/pm\.md\n {2}fix: node -e .*COPYFILE_EXCL.*\n {2}then: node .*--sync/);
    assert.doesNotMatch(m, /&&/);
    assert.match(m, /MISSING \.opencode\/commands\/c\.md\n {2}fix: node .*factory-init\.mjs --sync/);
    assert.match(m, /STALE \.opencode\/opencode\.json\n {2}fix: /);
    // Every failing line carries a fix.
    const lines = r.stdout.split('\n');
    lines.forEach((l, i) => { if (/^(NO_MANIFEST|STALE|MISSING|MODIFIED|DRIFT|TOOL_)/.test(l)) assert.match(lines[i + 1], /^ {2}fix: /, l); });
  } finally { f.cleanup(); }
});

test('--check clean project exits 0; no manifest fails', () => {
  const f = fixture();
  try {
    // Drop the skill entries that are drifted/missing on purpose.
    const lockPath = path.join(f.fac, 'agents', 'skills-lock.json');
    const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    for (const k of ['s-drift', 's-shadow', 's-hidden', 's-missing']) delete lock.skills[k];
    fs.writeFileSync(lockPath, JSON.stringify(lock));
    const r = run(f, ['--check', f.prj]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    fs.rmSync(path.join(f.prj, MANIFEST));
    const r2 = run(f, ['--check', f.prj]);
    assert.equal(r2.status, 1);
    assert.match(r2.stdout, /NO_MANIFEST/);
  } finally { f.cleanup(); }
});

test('skills: CRLF copy of an LF-locked skill is OK', () => {
  const f = fixture();
  try {
    fs.writeFileSync(path.join(f.oc, 's-ok', 'SKILL.md'), 'ok\r\n');
    assert.ok(section(run(f, ['--check', f.prj]).stdout, 'skills').includes('OK s-ok'));
  } finally { f.cleanup(); }
});

const py = spawnSync('python3', ['--version']).status === 0 ? 'python3' : null;
test('parity with python bin/skills-verify', { skip: !py && 'python3 not found' }, () => {
  const f = fixture();
  try {
    const p = spawnSync(py, [path.join(f.fac, 'bin', 'skills-verify')], { encoding: 'utf8', env: f.env });
    const n = run(f, ['--check', f.prj]);
    const pyLines = statusLines(p.stdout.split(/\r?\n/));
    const nLines = statusLines(section(n.stdout, 'skills'));
    // Intended divergence (BOOT-019): legacy Python checks the stale user copy first (DRIFT); node verifies the
    // factory copy (OK) and warns about the user copy. Summary counts differ by that one skill.
    const same = (ls) => ls.filter((l) => !/ s-shadow\b|^summary:/.test(l));
    assert.deepEqual(same(nLines), same(pyLines));
    assert.ok(pyLines.some((l) => l.startsWith('DRIFT s-shadow')));
    assert.ok(nLines.includes('OK s-shadow'));
    assert.match(n.stdout, /WARN STALE_GLOBAL_SKILL s-shadow at .*oc-skills/);
    // The fixture covers every status and root.
    for (const s of ['OK s-ok', 'OK s-fac', 'OK s-mkt', 'OK s-sync', 'SKIP s-skip', 'MISSING s-missing', 'MISSING s-hidden', 'DRIFT s-drift']) {
      assert.ok(pyLines.some((l) => l.startsWith(s)), s);
    }
    assert.equal(p.status, 1);
    assert.equal(n.status, 1);
  } finally { f.cleanup(); }
});

test('parity on the real factory lock and this machine', { skip: !py && 'python3 not found' }, () => {
  const p = spawnSync(py, [path.join(BIN, 'skills-verify')], { encoding: 'utf8' });
  const n = spawnSync(process.execPath, [path.join(BIN, 'factory-init.mjs'), '--check', os.tmpdir()], { encoding: 'utf8' });
  // Skills shipped in the factory are verified factory-first by node only (BOOT-019); compare the rest.
  const shipped = new Set(fs.readdirSync(path.join(BIN, '..', '.opencode', 'skills')));
  const rest = (ls) => ls.filter((l) => !l.startsWith('summary:') && !shipped.has(l.split(' ')[1]));
  assert.deepEqual(rest(statusLines(section(n.stdout, 'skills'))), rest(statusLines(p.stdout.split(/\r?\n/))));
});

test('q: POSIX single quotes, win32 double quotes', () => {
  assert.equal(q('/a/b-c.md', false), '/a/b-c.md');
  assert.equal(q('/a b/$x`y`', false), "'/a b/$x`y`'");
  assert.equal(q("/it's", false), "'/it'\\''s'");
  assert.equal(q('C:\\a\\b.md', true), 'C:\\a\\b.md');
  assert.equal(q('C:\\a b\\$x', true), '"C:\\a b\\$x"');
  assert.equal(q('a"b c', true), '"a\\"b c"');
  // Round-trip through a real POSIX shell.
  if (process.platform !== 'win32') {
    for (const s of ["a b", "$HOME", "`id`", "it's", 'q"x', "a\\b"]) {
      assert.equal(spawnSync('sh', ['-c', `printf %s ${q(s, false)}`], { encoding: 'utf8' }).stdout, s);
    }
  }
});

test('MODIFIED fix renames to .bak and refuses to overwrite one', () => {
  const f = fixture();
  try {
    const pm = path.join(f.prj, '.opencode', 'agents', 'pm.md');
    fs.writeFileSync(pm, 'user edit\n');
    const [bak] = checkManifest(f.fac, f.prj).find((i) => i.line.startsWith('MODIFIED')).fix;
    const argv = bak.match(/^node -e "(.*)" (.*)$/);
    const go = () => spawnSync(process.execPath, ['-e', argv[1], argv[2].replace(/^["']|["']$/g, '')], { encoding: 'utf8' });
    assert.equal(go().status, 0);
    assert.equal(fs.readFileSync(`${pm}.bak`, 'utf8'), 'user edit\n');
    assert.ok(!fs.existsSync(pm));
    fs.writeFileSync(pm, 'second edit\n');
    assert.notEqual(go().status, 0);
    assert.equal(fs.readFileSync(`${pm}.bak`, 'utf8'), 'user edit\n');
  } finally { f.cleanup(); }
});

test('manifest: directory at a file path is MISSING, orphan keys warn', () => {
  const f = fixture();
  try {
    const c = path.join(f.prj, '.opencode', 'commands', 'c.md');
    fs.rmSync(c); fs.mkdirSync(c);
    const mp = path.join(f.prj, MANIFEST);
    const m = JSON.parse(fs.readFileSync(mp, 'utf8'));
    m.files['.opencode/agents/gone.md'] = 'x';
    fs.writeFileSync(mp, JSON.stringify(m));
    const items = checkManifest(f.fac, f.prj);
    assert.ok(items.some((i) => i.level === 'fail' && i.line === 'MISSING .opencode/commands/c.md (not a file)'));
    assert.ok(items.some((i) => i.level === 'warn' && i.line.startsWith('ORPHAN .opencode/agents/gone.md')));
    assert.ok(!items.some((i) => i.line.startsWith('ERROR')));
    // Orphan alone does not fail.
    fs.rmdirSync(c); fs.writeFileSync(c, 'c\n');
    assert.ok(!checkManifest(f.fac, f.prj).some((i) => i.level === 'fail'));
  } finally { f.cleanup(); }
});

test('skills: names with a separator or .. are lock errors', () => {
  const f = fixture();
  try {
    const lockPath = path.join(f.fac, 'agents', 'skills-lock.json');
    const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    for (const n of ['../evil', 'a/b', 'a\\b', '..']) lock.skills[n] = lock.skills['s-ok'];
    fs.writeFileSync(lockPath, JSON.stringify(lock));
    const errs = checkSkills(f.fac, f.home, f.env).filter((i) => i.line.startsWith('LOCK_ERROR'));
    assert.equal(errs.length, 4);
    assert.ok(errs.every((i) => i.level === 'fail' && i.fix));
  } finally { f.cleanup(); }
});

test('vendored: OK, CRLF OK, DRIFT, MISSING, lock errors', () => {
  const f = fixture();
  try {
    const lockPath = path.join(f.fac, 'agents', 'skills-lock.json');
    const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    const ent = (body) => ({ source: 'x/y', sourceType: 'github', sha: 'a'.repeat(40), upstreamPath: 'u', computedHash: sha256(Buffer.from(body)) });
    write(path.join(f.fac, 'v', 'ok.js'), 'ok\n');
    write(path.join(f.fac, 'v', 'crlf.js'), 'c\r\n');
    write(path.join(f.fac, 'v', 'drift.js'), 'edited\n');
    lock.vendored = { 'v/ok.js': ent('ok\n'), 'v/crlf.js': ent('c\n'), 'v/drift.js': ent('d\n'), 'v/gone.js': ent('g\n') };
    for (const n of ['../evil', 'v/../ok.js', 'v\\ok.js', '/etc/passwd', 'C:/x']) lock.vendored[n] = ent('ok\n');
    fs.writeFileSync(lockPath, JSON.stringify(lock));
    const items = checkVendored(f.fac);
    const lines = items.map((i) => i.line);
    assert.equal(items.filter((i) => i.line.startsWith('LOCK_ERROR')).length, 5);
    assert.ok(lines.some((l) => l.startsWith('DRIFT v/drift.js')));
    assert.ok(lines.some((l) => l === 'MISSING v/gone.js'));
    assert.ok(!lines.some((l) => /ok\.js|crlf/.test(l) && !l.startsWith('LOCK_ERROR')), lines.join('\n'));
    assert.ok(items.filter((i) => i.level === 'fail').every((i) => i.fix));
    assert.ok(lines.includes('summary: 2 ok, 7 missing/drift/error'));
    const r = run(f, ['--check', f.prj]);
    assert.match(section(r.stdout, 'vendored').join('\n'), /DRIFT v\/drift\.js[\s\S]*fix: git -C .* checkout -- v\/drift\.js/);
    assert.equal(r.status, 1);
  } finally { f.cleanup(); }
});

test('vendored: real factory lock verifies clean', () => {
  const items = checkVendored(path.resolve(BIN, '..'));
  assert.deepEqual(items.filter((i) => i.level !== 'ok'), []);
});

test('checkTools: edition noted as not verifiable', () => {
  const f = fixture();
  try {
    write(path.join(f.fac, 'tools.lock.json'), JSON.stringify({ tools: { rtk: { required: false, edition: 'rtk-oss', version: '1.3.0' } } }));
    assert.equal(checkTools(f.fac, () => 'rtk 1.3.0')[0].line, 'OK rtk 1.3.0 (edition rtk-oss not verifiable)');
  } finally { f.cleanup(); }
});

test('CLI launched through a symlinked dir and file still runs', () => {
  const f = fixture();
  try {
    const linkDir = path.join(f.root, 'linkbin'), linkFile = path.join(f.root, 'fi.mjs');
    try {
      fs.symlinkSync(path.join(f.fac, 'bin'), linkDir, 'junction');
      fs.symlinkSync(path.join(f.fac, 'bin', 'factory-init.mjs'), linkFile);
    } catch (e) {
      if (process.platform === 'win32' && e.code === 'EPERM') return; // no symlink privilege
      throw e;
    }
    for (const s of [path.join(linkDir, 'factory-init.mjs'), linkFile]) {
      const r = spawnSync(process.execPath, [s, '--bogus'], { encoding: 'utf8', env: f.env });
      assert.equal(r.status, 2, s);
      assert.match(r.stderr, /unknown option: --bogus/);
    }
  } finally { f.cleanup(); }
});

// ---------------------------------------------------------------------------
// --sync (BOOT-003)
// ---------------------------------------------------------------------------
// Factory with every --sync input, a fresh project, and a skills lock that --check passes.
function syncFixture() {
  const f = fixture();
  write(path.join(f.fac, '.opencode', 'plugins', 'p.js'), 'export default {}\n');
  write(path.join(f.fac, '.opencode', 'skills', 's-fac', 'references', 'r.md'), 'ref\n');
  write(path.join(f.fac, '.env.example'), 'KEY=example\n');
  write(path.join(f.fac, 'templates', 'prd.md'), 'prd\n');
  write(path.join(f.fac, 'templates', 'envrc'), 'dotenv_if_exists\n');
  const lockPath = path.join(f.fac, 'agents', 'skills-lock.json');
  const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
  for (const k of ['s-drift', 's-shadow', 's-hidden', 's-missing']) delete lock.skills[k];
  fs.writeFileSync(lockPath, JSON.stringify(lock));
  f.p2 = path.join(f.root, 'p2');
  fs.mkdirSync(f.p2);
  return f;
}

function lsTree(dir) {
  const out = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      out.push([p, fs.lstatSync(p)]);
      if (e.isDirectory()) walk(p);
    }
  };
  walk(dir);
  return out;
}

const counts = (stdout) => stdout.match(/^sync: (\d+) written, (\d+) removed/m)?.slice(1).map(Number);

test('--sync: fresh project gets copies, manifest, user files; second run writes 0; --check exits 0', () => {
  const f = syncFixture();
  try {
    const homeBefore = treeHash(f.home);
    const facBefore = treeHash(f.fac);
    const r = run(f, ['--sync', f.p2]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const owned = plan(f.fac);
    assert.ok('.opencode/plugins/p.js' in owned && '.opencode/skills/s-fac/references/r.md' in owned);
    for (const [rel, src] of Object.entries(owned)) assert.deepEqual(fs.readFileSync(path.join(f.p2, ...rel.split('/'))), fs.readFileSync(src), rel);
    // AC-2: manifest lists every owned path with its sha256; non-git factory -> 'nogit'.
    const m = readManifest(f.p2);
    assert.equal(m.factorySha, 'nogit');
    assert.deepEqual(Object.keys(m.files), Object.keys(owned));
    for (const [rel, src] of Object.entries(owned)) assert.equal(m.files[rel], sha256(fs.readFileSync(src)));
    // AC-3: user files created.
    assert.equal(fs.readFileSync(path.join(f.p2, '.env'), 'utf8'), 'KEY=example\n');
    assert.equal(fs.readFileSync(path.join(f.p2, 'templates', 'prd.md'), 'utf8'), 'prd\n');
    assert.ok(!fs.existsSync(path.join(f.p2, 'templates', 'envrc')));
    assert.equal(fs.existsSync(path.join(f.p2, '.envrc')), process.platform !== 'win32');
    // AC-6: no symlinks; no temp files left behind.
    for (const [p, st] of lsTree(f.root)) {
      assert.ok(!st.isSymbolicLink(), `symlink ${p}`);
      assert.doesNotMatch(p, /factory-tmp/);
    }
    // AC-7: nothing outside the project (fake HOME and factory untouched, no ~/.config/opencode).
    assert.equal(treeHash(f.home), homeBefore);
    assert.equal(treeHash(f.fac), facBefore);
    assert.ok(!fs.existsSync(path.join(f.home, '.config', 'opencode')));
    // AC-8 + AC-4: second run writes nothing, .gitignore lines appear once.
    const [w1] = counts(r.stdout);
    assert.ok(w1 > 0);
    const before = treeHash(f.p2);
    const r2 = run(f, ['--sync', f.p2]);
    assert.equal(r2.status, 0, r2.stdout);
    assert.deepEqual(counts(r2.stdout), [0, 0], r2.stdout);
    assert.equal(treeHash(f.p2), before);
    const gi = fs.readFileSync(path.join(f.p2, '.gitignore'), 'utf8').split('\n');
    for (const l of GITIGNORE_LINES) assert.equal(gi.filter((x) => x === l).length, 1, l);
    // AC-10
    const c = run(f, ['--check', f.p2]);
    assert.equal(c.status, 0, c.stdout);
  } finally { f.cleanup(); }
});

test('--sync: pre-existing user files are never rewritten', () => {
  const f = syncFixture();
  try {
    const env = Buffer.from('SECRET=mine\r\nno newline');
    write(path.join(f.p2, '.env'), env);
    write(path.join(f.p2, 'templates', 'own.md'), 'own\n');
    write(path.join(f.p2, '.envrc'), 'use nix\n');
    write(path.join(f.p2, '.gitignore'), 'node_modules/\r\n/.env');
    assert.equal(run(f, ['--sync', f.p2]).status, 0);
    assert.deepEqual(fs.readFileSync(path.join(f.p2, '.env')), env);
    assert.deepEqual(fs.readdirSync(path.join(f.p2, 'templates')), ['own.md']);
    assert.equal(fs.readFileSync(path.join(f.p2, '.envrc'), 'utf8'), 'use nix\n');
    const gi = fs.readFileSync(path.join(f.p2, '.gitignore'), 'utf8');
    assert.ok(gi.startsWith('node_modules/\r\n/.env\r\n'), JSON.stringify(gi));
    assert.equal(gi.split('\r\n').filter((l) => l === '/.env').length, 1);
    assert.doesNotMatch(gi.replaceAll('\r\n', ''), /\n/); // user's CRLF kept
  } finally { f.cleanup(); }
});

test('--sync: MODIFIED and unowned files are kept, stale owned updated, orphans handled', () => {
  const f = syncFixture();
  try {
    assert.equal(run(f, ['--sync', f.p2]).status, 0);
    const mp = path.join(f.p2, MANIFEST);
    const m = JSON.parse(fs.readFileSync(mp, 'utf8'));
    m.files['.opencode/agents/gone.md'] = sha256('gone\n');
    m.files['.opencode/agents/edited-gone.md'] = sha256('gone\n');
    m.files['.opencode/agents/sub/old.md'] = sha256('old\n');
    m.files['../outside.md'] = sha256('x\n');
    fs.writeFileSync(mp, JSON.stringify(m));
    write(path.join(f.p2, '.opencode', 'agents', 'gone.md'), 'gone\n');
    write(path.join(f.p2, '.opencode', 'agents', 'edited-gone.md'), 'user edit\n');
    write(path.join(f.p2, '.opencode', 'agents', 'sub', 'old.md'), 'old\n');
    write(path.join(f.root, 'outside.md'), 'x\n');
    write(path.join(f.p2, '.opencode', 'agents', 'pm.md'), 'user edit\n'); // owned, modified
    write(path.join(f.fac, 'commands', 'c.md'), 'c v2\n'); // owned, stale
    write(path.join(f.fac, 'agents', 'new.md'), 'new\n'); // new owned path, but the user already has one
    write(path.join(f.p2, '.opencode', 'agents', 'new.md'), 'mine\n');
    const r = run(f, ['--sync', f.p2]);
    assert.equal(r.status, 1, r.stdout);
    const a = (n) => fs.readFileSync(path.join(f.p2, '.opencode', 'agents', n), 'utf8');
    assert.equal(a('pm.md'), 'user edit\n');
    assert.equal(a('new.md'), 'mine\n');
    assert.match(r.stdout, /MODIFIED \.opencode\/agents\/pm\.md \(not overwritten\)\n {2}fix: node -e .*COPYFILE_EXCL.*\n {2}then: node .*--sync/);
    assert.match(r.stdout, /MODIFIED \.opencode\/agents\/new\.md/);
    assert.equal(fs.readFileSync(path.join(f.p2, '.opencode', 'commands', 'c.md'), 'utf8'), 'c v2\n');
    assert.ok(!fs.existsSync(path.join(f.p2, '.opencode', 'agents', 'gone.md')));
    assert.ok(!fs.existsSync(path.join(f.p2, '.opencode', 'agents', 'sub')), 'empty orphan dir pruned');
    assert.equal(a('edited-gone.md'), 'user edit\n');
    assert.match(r.stdout, /WARN ORPHAN \.opencode\/agents\/edited-gone\.md \(modified, not removed\)/);
    assert.ok(fs.existsSync(path.join(f.root, 'outside.md')));
    assert.deepEqual(counts(r.stdout), [2, 2], r.stdout); // c.md + manifest; gone.md + sub/old.md
    const m2 = readManifest(f.p2);
    assert.equal(m2.files['.opencode/agents/pm.md'], m.files['.opencode/agents/pm.md'], 'MODIFIED keeps old hash');
    assert.ok(!('.opencode/agents/new.md' in m2.files));
    assert.ok('.opencode/agents/edited-gone.md' in m2.files && !('.opencode/agents/gone.md' in m2.files));
    // --check agrees: same MODIFIED paths, orphan only warns.
    const c = section(run(f, ['--check', f.p2]).stdout, 'manifest').join('\n');
    assert.match(c, /^MODIFIED \.opencode\/agents\/pm\.md$/m);
    assert.match(c, /^MODIFIED \.opencode\/agents\/new\.md$/m);
    assert.doesNotMatch(c, /STALE|MISSING/);
    // After the .bak fix, --sync restores the file and the project is clean.
    for (const n of ['pm.md', 'new.md']) fs.renameSync(path.join(f.p2, '.opencode', 'agents', n), path.join(f.p2, '.opencode', 'agents', `${n}.bak`));
    assert.equal(run(f, ['--sync', f.p2]).status, 0);
    assert.equal(a('pm.md'), 'pm\n');
  } finally { f.cleanup(); }
});

test('--sync: symlinked .opencode pointing outside the project is not written through', () => {
  const f = syncFixture();
  try {
    const out = path.join(f.home, '.config', 'opencode');
    fs.mkdirSync(out, { recursive: true });
    try { fs.symlinkSync(out, path.join(f.p2, '.opencode'), 'junction'); } catch (e) {
      if (process.platform === 'win32' && e.code === 'EPERM') return;
      throw e;
    }
    const r = run(f, ['--sync', f.p2]);
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stdout, /resolves outside the project/);
    assert.deepEqual(fs.readdirSync(out), []);
  } finally { f.cleanup(); }
});

const hasGit = spawnSync('git', ['--version']).status === 0;
test('--sync: warns when .env is not git-ignored', { skip: !hasGit && 'git not found' }, () => {
  const f = syncFixture();
  try {
    assert.equal(spawnSync('git', ['init', '-q', f.p2]).status, 0);
    const r = run(f, ['--sync', f.p2]);
    assert.doesNotMatch(r.stdout, /ENV_NOT_IGNORED/);
    fs.appendFileSync(path.join(f.p2, '.gitignore'), '!/.env\n');
    const r2 = run(f, ['--sync', f.p2]);
    assert.equal(r2.status, 0);
    assert.match(r2.stdout, /WARN ENV_NOT_IGNORED/);
  } finally { f.cleanup(); }
});

test('--sync refuses the factory itself; factorySha is nogit unless the factory is a repo root', { skip: !hasGit && 'git not found' }, () => {
  const f = syncFixture();
  try {
    const r = run(f, ['--sync', f.fac]);
    assert.equal(r.status, 2);
    assert.match(r.stderr, /factory into itself/);
    assert.equal(spawnSync('git', ['init', '-q', f.root]).status, 0); // factory nested in another repo
    assert.equal(factorySha(f.fac), 'nogit');
    const g = (...a) => spawnSync('git', ['-C', f.fac, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' });
    g('init', '-q'); g('add', '-A'); g('commit', '-qm', 'x');
    assert.match(factorySha(f.fac), /^[0-9a-f]{40}$/);
  } finally { f.cleanup(); }
});

test('--sync refuses an empty plan: nothing written or deleted', () => {
  const f = syncFixture();
  try {
    assert.equal(run(f, ['--sync', f.p2]).status, 0);
    for (const d of ['agents', 'commands', '.opencode', 'opencode.json']) fs.rmSync(path.join(f.fac, d), { recursive: true, force: true });
    const before = treeHash(f.p2);
    const r = run(f, ['--sync', f.p2]);
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stderr, /ships no owned files/);
    assert.equal(treeHash(f.p2), before);
  } finally { f.cleanup(); }
});

test('--sync: .opencode symlinked into the factory checkout is never written or deleted', () => {
  const f = syncFixture();
  try {
    // Factory nested in the project (.factory layout): f.root is the project, .opencode links into the checkout.
    try { fs.symlinkSync(path.join(f.fac, '.opencode'), path.join(f.root, '.opencode'), 'junction'); } catch (e) {
      if (process.platform === 'win32' && e.code === 'EPERM') return;
      throw e;
    }
    // Manifest (read through the link) lists an unmodified orphan inside the factory: must not be deleted.
    const victim = path.join(f.fac, '.opencode', 'other', 'o.md');
    write(victim, 'o\n');
    write(path.join(f.fac, MANIFEST), JSON.stringify({ factorySha: 'x', files: { '.opencode/other/o.md': sha256('o\n') } }));
    const before = treeHash(path.join(f.fac, '.opencode'));
    const r = run(f, ['--sync', f.root]);
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stdout, /resolves outside the project/);
    assert.equal(treeHash(path.join(f.fac, '.opencode')), before);
    assert.ok(fs.existsSync(victim));
  } finally { f.cleanup(); }
});

test('--sync: invalid or escaping orphan keys only warn, never name an outside path', () => {
  const f = syncFixture();
  try {
    assert.equal(run(f, ['--sync', f.p2]).status, 0);
    const out = path.join(f.root, 'ext');
    write(path.join(out, 'a.md'), 'a\n');
    try { fs.symlinkSync(out, path.join(f.p2, '.opencode', 'ext'), 'junction'); } catch (e) {
      if (process.platform === 'win32' && e.code === 'EPERM') return;
      throw e;
    }
    const mp = path.join(f.p2, MANIFEST);
    const m = JSON.parse(fs.readFileSync(mp, 'utf8'));
    m.files['.opencode/..\\..\\x'] = sha256('x\n');
    m.files['.opencode/ext/a.md'] = sha256('a\n');
    fs.writeFileSync(mp, JSON.stringify(m));
    const r = run(f, ['--sync', f.p2]);
    assert.equal(r.status, 0, r.stdout);
    assert.match(r.stdout, /WARN ORPHAN \.opencode\/\.\.\\\.\.\\x \(invalid manifest path, ignored\)/);
    assert.match(r.stdout, /WARN ORPHAN \.opencode\/ext\/a\.md \(invalid manifest path, ignored\)/);
    assert.ok(!r.stdout.includes(out), r.stdout);
    assert.equal(fs.readFileSync(path.join(out, 'a.md'), 'utf8'), 'a\n');
  } finally { f.cleanup(); }
});

test('plan: skips junk in the factory walk; uses git ls-files when the factory is a repo root', { skip: !hasGit && 'git not found' }, () => {
  const f = fixture();
  try {
    const sk = path.join(f.fac, '.opencode', 'skills', 's-fac');
    for (const n of ['.DS_Store', 'x.swp', 'x.md~', 'node_modules/m.js', '.ver']) write(path.join(sk, n), 'j\n');
    let keys = Object.keys(plan(f.fac)).filter((k) => k.startsWith('.opencode/skills/s-fac/'));
    assert.deepEqual(keys.sort(), ['.opencode/skills/s-fac/.ver', '.opencode/skills/s-fac/SKILL.md']);
    const g = (...a) => spawnSync('git', ['-C', f.fac, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' });
    g('init', '-q'); g('add', '.opencode/skills/s-fac/SKILL.md', '.opencode/skills/s-fac/.DS_Store', 'agents', 'commands'); g('commit', '-qm', 'x');
    keys = Object.keys(plan(f.fac));
    assert.ok(keys.includes('.opencode/skills/s-fac/.DS_Store'), 'tracked file ships');
    assert.ok(!keys.includes('.opencode/skills/s-fac/.ver') && !keys.includes('.opencode/skills/s-shadow/SKILL.md'), 'untracked files do not ship');
    assert.ok(keys.includes('.opencode/agents/pm.md'), 'non-recursive dirs still walked');
  } finally { f.cleanup(); }
});

test('plan on this factory ships tracked dotfiles', { skip: !hasGit && 'git not found' }, () => {
  const fac = path.resolve(BIN, '..');
  if (factorySha(fac) === 'nogit' || !fs.existsSync(path.join(fac, '.opencode/skills/graphify/.graphify_version'))) return;
  assert.ok('.opencode/skills/graphify/.graphify_version' in plan(fac));
});

// ---------------------------------------------------------------------------
// --sync --hook (BOOT-004)
// ---------------------------------------------------------------------------
const hook = (f, prj, env = {}) => spawnSync(process.execPath, [path.join(f.fac, 'bin', 'factory-init.mjs'), '--sync', '--hook', prj], { encoding: 'utf8', env: { ...f.env, ...env } });
const oneLine = (r) => { assert.equal(r.status, 0, r.stderr); assert.equal(r.stdout, ''); assert.equal(r.stderr.trimEnd().split('\n').length, 1, r.stderr); };

test('--hook: fresh project synced quietly; no-op run prints nothing at all', () => {
  const f = syncFixture();
  try {
    const r = hook(f, f.p2);
    oneLine(r);
    assert.match(r.stderr, /^factory-init: \d+ written, 0 removed/);
    // ADR-0005 table: hook mode does the create-only user-file steps too.
    assert.ok(fs.existsSync(path.join(f.p2, '.env')) && fs.existsSync(path.join(f.p2, '.gitignore')));
    assert.equal(run(f, ['--check', f.p2]).status, 0);
    const before = treeHash(f.p2);
    const r2 = hook(f, f.p2);
    assert.deepEqual([r2.status, r2.stdout, r2.stderr], [0, '', '']);
    assert.equal(treeHash(f.p2), before);
  } finally { f.cleanup(); }
});

test('--hook: updates unmodified owned files, leaves a user-edited one and reports MODIFIED', () => {
  const f = syncFixture();
  try {
    assert.equal(run(f, ['--sync', f.p2]).status, 0);
    write(path.join(f.fac, 'agents', 'pm.md'), 'pm v2\n');
    write(path.join(f.fac, 'commands', 'c.md'), 'c v2\n');
    write(path.join(f.p2, '.opencode', 'commands', 'c.md'), 'user edit\n');
    write(path.join(f.p2, '.env'), 'MINE=1\n');
    const r = hook(f, f.p2);
    oneLine(r);
    // 2 = pm.md + manifest.
    assert.match(r.stderr, /2 written, 0 removed; MODIFIED \.opencode\/commands\/c\.md \(not overwritten\)/);
    assert.equal(fs.readFileSync(path.join(f.p2, '.opencode', 'agents', 'pm.md'), 'utf8'), 'pm v2\n');
    assert.equal(fs.readFileSync(path.join(f.p2, '.opencode', 'commands', 'c.md'), 'utf8'), 'user edit\n');
    assert.equal(fs.readFileSync(path.join(f.p2, '.env'), 'utf8'), 'MINE=1\n');
  } finally { f.cleanup(); }
});

test('--hook: codegraph pin change is reported, not pre-warmed', () => {
  const f = syncFixture();
  try {
    write(path.join(f.fac, 'opencode.json'), '{"mcp":{"codegraph":{"command":["npx","-y","@colbymchenry/codegraph@1.0.0","serve"]}}}\n');
    assert.equal(run(f, ['--sync', f.p2]).status, 0);
    assert.deepEqual(hook(f, f.p2).stderr, '', 'same pin: quiet');
    write(path.join(f.fac, 'opencode.json'), '{"mcp":{"codegraph":{"command":["npx","-y","@colbymchenry/codegraph@1.1.0","serve"]}}}\n');
    const r = hook(f, f.p2);
    oneLine(r);
    assert.match(r.stderr, /CODEGRAPH_PIN 1\.0\.0 -> 1\.1\.0: run node .*factory-init\.mjs --sync/);
    assert.doesNotMatch(run(f, ['--sync', f.p2]).stdout, /CODEGRAPH_PIN/, 'explicit sync does not warn');
  } finally { f.cleanup(); }
});

test('--hook: pin change warns every session until an explicit --sync records prewarmedPin', () => {
  const f = syncFixture();
  try {
    const oc = (v) => write(path.join(f.fac, 'opencode.json'), `{"mcp":{"codegraph":{"command":["npx","-y","@colbymchenry/codegraph@${v}","serve"]}}}\n`);
    const pinOf = () => readManifest(f.p2).prewarmedPin;
    oc('1.6.7');
    assert.equal(run(f, ['--sync', f.p2]).status, 0);
    assert.equal(pinOf(), '1.6.7');
    oc('1.6.8');
    for (let i = 0; i < 2; i++) {
      const r = hook(f, f.p2);
      oneLine(r);
      assert.match(r.stderr, /CODEGRAPH_PIN 1\.6\.7 -> 1\.6\.8/, `hook run ${i + 1}`);
      assert.equal(pinOf(), '1.6.7', 'hook never records the pin');
    }
    assert.match(fs.readFileSync(path.join(f.p2, '.opencode', 'opencode.json'), 'utf8'), /codegraph@1\.6\.8/, 'hook still updates opencode.json');
    assert.equal(run(f, ['--sync', f.p2]).status, 0);
    assert.equal(pinOf(), '1.6.8');
    assert.deepEqual(hook(f, f.p2).stderr, '', 'cleared by explicit sync');
    // Old manifest without prewarmedPin: warn.
    const mp = path.join(f.p2, MANIFEST), m = JSON.parse(fs.readFileSync(mp, 'utf8'));
    delete m.prewarmedPin;
    fs.writeFileSync(mp, JSON.stringify(m));
    assert.match(hook(f, f.p2).stderr, /CODEGRAPH_PIN none -> 1\.6\.8/);
  } finally { f.cleanup(); }
});

test('CODEGRAPH_PIN matches exact semver only', () => {
  assert.equal(CODEGRAPH_PIN.exec('"@colbymchenry/codegraph@1.6.7"')?.[1], '1.6.7');
  for (const s of ['"@colbymchenry/codegraph@latest"', '"@colbymchenry/codegraph@1.6"', '"@colbymchenry/codegraph@1.6.7-beta"', '"@colbymchenry/codegraph@^1.6.7"']) assert.equal(CODEGRAPH_PIN.exec(s), null, s);
});

test('real factory pins: codegraph semver and equal, ponytail exact, marketplace github shas', () => {
  const fac = path.resolve(BIN, '..');
  const read = (rel) => fs.readFileSync(path.join(fac, rel), 'utf8');
  const pins = ['.mcp.json', 'opencode.json'].map((rel) => CODEGRAPH_PIN.exec(read(rel))?.[1]);
  for (const p of pins) assert.match(p ?? '', /^\d+\.\d+\.\d+$/);
  assert.equal(pins[0], pins[1], '.mcp.json and opencode.json codegraph pins differ');
  const ponytail = JSON.parse(read('opencode.json')).plugins.filter((p) => p.includes('ponytail'));
  assert.ok(ponytail.length > 0, 'ponytail plugin listed');
  for (const p of ponytail) assert.match(p, /^@[\w-]+\/ponytail@\d+\.\d+\.\d+$/);
  const gh = JSON.parse(read('.claude-plugin/marketplace.json')).plugins.filter((p) => p.source?.source === 'github');
  assert.ok(gh.length > 0, 'github entries present');
  for (const p of gh) assert.match(p.source.sha ?? '', /^[0-9a-f]{40}$/, p.name);
});

// Stub every tool a sync could reach for; only git may run (AC-2).
test('--hook: spawns nothing but git (stubbed PATH)', { skip: (process.platform === 'win32' || !hasGit) && 'POSIX stubs + git needed' }, () => {
  const f = syncFixture();
  try {
    const bin = path.join(f.root, 'stub-bin'), logf = path.join(f.root, 'spawn.log');
    const realGit = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
    for (const t of ['git', 'claude', 'npx', 'npm', 'rtk', 'curl', 'wget', 'codegraph', 'sh', 'bash', 'python3']) {
      const tail = t === 'git' ? `exec ${q(realGit)} "$@"` : 'exit 0';
      write(path.join(bin, t), `#!/bin/sh\necho "${t} $*" >> ${q(logf)}\n${tail}\n`);
      fs.chmodSync(path.join(bin, t), 0o755);
    }
    write(path.join(f.fac, 'opencode.json'), '{"x":"@colbymchenry/codegraph@1.1.0"}\n');
    for (const env of [{}, {}, { FACTORY_NO_AUTOSYNC: '1' }]) assert.equal(hook(f, f.p2, { ...env, PATH: bin }).status, 0);
    const calls = fs.existsSync(logf) ? fs.readFileSync(logf, 'utf8').trim().split('\n') : [];
    assert.ok(calls.length > 0, 'stub PATH is used');
    for (const c of calls) assert.match(c, /^git /, c);
  } finally { f.cleanup(); }
});

test('--hook: FACTORY_NO_AUTOSYNC=1 is read-only, exits 0, one line on drift', () => {
  const f = syncFixture();
  try {
    const before = treeHash(f.root);
    const r = hook(f, f.p2, { FACTORY_NO_AUTOSYNC: '1' });
    assert.equal(treeHash(f.root), before, 'no writes');
    oneLine(r);
    assert.match(r.stderr, /^factory-init \(autosync off\): NO_MANIFEST .*details: node .*--check/);
    assert.equal(run(f, ['--sync', f.p2]).status, 0);
    assert.deepEqual(hook(f, f.p2, { FACTORY_NO_AUTOSYNC: '1' }).stderr, '');
  } finally { f.cleanup(); }
});

test('--hook: always exits 0 with one stderr line on every failure', () => {
  const f = syncFixture();
  try {
    assert.equal(run(f, ['--sync', f.p2]).status, 0);
    const cases = [
      ['missing project', () => {}, path.join(f.root, 'nope'), /project is not a directory/],
      ['factory itself', () => {}, f.fac, /refusing to --sync the factory into itself/],
      ['corrupt manifest', () => { write(path.join(f.p2, MANIFEST), '{bad'); write(path.join(f.p2, '.opencode', 'agents', 'pm.md'), 'edit\n'); }, f.p2, /MODIFIED \.opencode\/agents\/pm\.md/],
      ['.opencode is a file', () => { fs.rmSync(path.join(f.p2, '.opencode'), { recursive: true }); write(path.join(f.p2, '.opencode'), 'x'); }, f.p2, /ERROR/],
      ['empty plan (missing submodule content)', () => { for (const d of ['agents', 'commands', '.opencode', 'opencode.json']) fs.rmSync(path.join(f.fac, d), { recursive: true, force: true }); }, f.p2, /ships no owned files/],
    ];
    for (const [name, setup, prj, re] of cases) {
      setup();
      const r = hook(f, prj);
      assert.equal(r.status, 0, name);
      assert.equal(r.stdout, '', name);
      assert.equal(r.stderr.trimEnd().split('\n').length, 1, `${name}: ${r.stderr}`);
      assert.match(r.stderr, re, name);
    }
  } finally { f.cleanup(); }
});

test('--hook: read-only project dir exits 0', { skip: (process.platform === 'win32' || process.getuid?.() === 0) && 'needs POSIX non-root' }, () => {
  const f = syncFixture();
  try {
    assert.equal(run(f, ['--sync', f.p2]).status, 0);
    write(path.join(f.fac, 'agents', 'pm.md'), 'pm v2\n');
    const ro = [f.p2, path.join(f.p2, '.opencode'), path.join(f.p2, '.opencode', 'agents')];
    for (const d of ro) fs.chmodSync(d, 0o555);
    try {
      const r = hook(f, f.p2);
      oneLine(r);
      assert.match(r.stderr, /ERROR .opencode\/agents\/pm\.md/);
    } finally { for (const d of ro) fs.chmodSync(d, 0o755); }
  } finally { f.cleanup(); }
});

// AC-3: real factory (this repo) into a temp project; median of 5 no-op hook runs.
test('--hook: no-op on an already-synced project is fast (median of 5 < 1 s)', { skip: process.platform === 'win32' && 'Windows timing is BOOT-018' }, () => {
  const prj = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-hook-'));
  try {
    const script = path.join(BIN, 'factory-init.mjs');
    const go = (...a) => spawnSync(process.execPath, [script, ...a, prj], { encoding: 'utf8' });
    go('--sync');
    go('--sync', '--hook');
    const ms = [];
    for (let i = 0; i < 5; i++) {
      const t = process.hrtime.bigint();
      const r = go('--sync', '--hook');
      ms.push(Number(process.hrtime.bigint() - t) / 1e6);
      assert.deepEqual([r.status, r.stdout], [0, '']);
    }
    const median = ms.sort((a, b) => a - b)[2];
    console.log(`# hook no-op ms: ${ms.map((x) => x.toFixed(0)).join(' ')} median ${median.toFixed(0)}`);
    assert.ok(median < 1000, `median ${median} ms`);
  } finally { fs.rmSync(prj, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------------------
// --sync steps 6-7: Claude Code wiring + codegraph (BOOT-005)
// ---------------------------------------------------------------------------
const PIN = '1.6.7';
const cgFixture = () => {
  const f = syncFixture();
  write(path.join(f.fac, 'opencode.json'), `{"mcp":{"codegraph":{"command":["npx","-y","@colbymchenry/codegraph@${PIN}","serve","--mcp"]}}}\n`);
  return f;
};
const isWin = process.platform === 'win32';
const at = (c) => c.replace(/ @ .*$/, ''); // drop the logged cwd

test('--sync: claude + codegraph steps run with exact args, relative marketplace path, idempotent', () => {
  const f = cgFixture();
  try {
    // Existing settings: other keys, 4-space indent, a user marketplace; all kept.
    const sp = path.join(f.p2, '.claude', 'settings.json');
    write(sp, JSON.stringify({ permissions: { allow: ['Bash(ls)'] }, extraKnownMarketplaces: { mine: { source: { source: 'github', repo: 'a/b' } } } }, null, 4) + '\n');
    const r = run(f, ['--sync', f.p2]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const calls = f.stub.calls();
    assert.deepEqual(calls.map(at), [
      'claude plugin marketplace add ../factory --scope local',
      'claude plugin install opencode-agents@opencode-agents --scope project',
      `npx -y @colbymchenry/codegraph@${PIN} --version`,
      `npx -y @colbymchenry/codegraph@${PIN} init -y`,
    ]);
    if (!isWin) for (const c of calls) assert.ok(c.endsWith(` @ ${fs.realpathSync(f.p2)}`) || c.endsWith(` @ ${f.p2}`), `cwd is the project: ${c}`);
    for (const c of calls) assert.doesNotMatch(c, /marketplace add .*--scope project/);
    const text = fs.readFileSync(sp, 'utf8');
    assert.match(text, /\n {4}"permissions"/, '4-space indent kept');
    const st = JSON.parse(text);
    assert.deepEqual(st.permissions, { allow: ['Bash(ls)'] });
    assert.deepEqual(st.extraKnownMarketplaces, {
      mine: { source: { source: 'github', repo: 'a/b' } },
      'opencode-agents': { source: { source: 'directory', path: '../factory' } },
    });
    assert.deepEqual(st.enabledPlugins, { 'opencode-agents@opencode-agents': true });
    assert.equal(readManifest(f.p2).prewarmedPin, PIN, 'recorded after a successful pre-warm');
    // Second run: settings and manifest unchanged; init skipped once .codegraph/ exists.
    fs.mkdirSync(path.join(f.p2, '.codegraph'));
    fs.rmSync(f.stub.log);
    const before = treeHash(f.p2);
    const r2 = run(f, ['--sync', f.p2]);
    assert.equal(r2.status, 0, r2.stdout);
    assert.deepEqual(counts(r2.stdout), [0, 0], r2.stdout);
    assert.equal(treeHash(f.p2), before);
    assert.ok(!f.stub.calls().some((c) => / init /.test(at(c) + ' ')), 'no init when .codegraph/ exists');
    // --check: Claude section clean, prewarm matches, stub MCP answers the probe.
    const c = run(f, ['--check', f.p2]);
    assert.equal(c.status, 0, c.stdout);
    assert.match(section(c.stdout, 'claude').join('\n'), /OK claude settings/);
    assert.match(section(c.stdout, 'codegraph').join('\n'), new RegExp(`OK codegraph ${PIN} MCP initialize answered`));
  } finally { f.cleanup(); }
});

test('--sync: fresh project gets .claude/settings.json created (./ prefix for a nested factory)', () => {
  const f = cgFixture();
  try {
    // Factory nested in the project, like the .factory submodule.
    const prj = path.join(f.root, 'outer');
    fs.mkdirSync(prj);
    fs.cpSync(f.fac, path.join(prj, '.factory'), { recursive: true });
    const r = spawnSync(process.execPath, [path.join(prj, '.factory', 'bin', 'factory-init.mjs'), '--sync', prj], { encoding: 'utf8', env: f.env });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const st = JSON.parse(fs.readFileSync(path.join(prj, '.claude', 'settings.json'), 'utf8'));
    assert.equal(st.extraKnownMarketplaces['opencode-agents'].source.path, './.factory');
    assert.equal(f.stub.calls().map(at)[0], 'claude plugin marketplace add ./.factory --scope local');
  } finally { f.cleanup(); }
});

test('--sync --hook never runs claude/npx nor writes .claude/settings.json', () => {
  const f = cgFixture();
  try {
    for (const env of [{}, {}, { FACTORY_NO_AUTOSYNC: '1' }]) assert.equal(hook(f, f.p2, env).status, 0);
    assert.deepEqual(f.stub.calls(), []);
    assert.ok(!fs.existsSync(path.join(f.p2, '.claude')));
    assert.equal(readManifest(f.p2).prewarmedPin, undefined);
  } finally { f.cleanup(); }
});

test('--sync: claude missing -> hint, exit 0; settings still written; codegraph still pre-warmed', () => {
  const f = cgFixture();
  try {
    const only = stubBin(path.join(f.root, 'npx-only'), ['npx']);
    // win32: the .cmd stub needs findstr from System32 (no claude there).
    const PATH = process.platform === 'win32' ? `${only.bin};${path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32')}` : only.bin;
    const r = spawnSync(process.execPath, [path.join(f.fac, 'bin', 'factory-init.mjs'), '--sync', f.p2], { encoding: 'utf8', env: { ...f.env, [PATH_KEY]: PATH } });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /WARN CLAUDE_MISSING .*\n {2}fix: install Claude Code/);
    assert.ok(fs.existsSync(path.join(f.p2, '.claude', 'settings.json')));
    assert.deepEqual(only.calls().map(at), [`npx -y @colbymchenry/codegraph@${PIN} --version`, `npx -y @colbymchenry/codegraph@${PIN} init -y`]);
  } finally { f.cleanup(); }
});

test('--sync: npx pre-warm failure warns, keeps exit 0, records no pin, skips init', () => {
  const f = cgFixture();
  try {
    const r = spawnSync(process.execPath, [path.join(f.fac, 'bin', 'factory-init.mjs'), '--sync', f.p2], { encoding: 'utf8', env: { ...f.env, STUB_FAIL: 'npx' } });
    assert.equal(r.status, 0, r.stdout);
    assert.match(r.stdout, /WARN CODEGRAPH_PREWARM_FAILED/);
    assert.match(r.stdout, /npm i -g @colbymchenry\/codegraph@1\.6\.7/);
    assert.equal(readManifest(f.p2).prewarmedPin, undefined);
    assert.ok(!f.stub.calls().some((c) => / init -y/.test(c)));
    // --check: probe fails (server exits) -> warn with fix, still exit 0; pin mismatch warned.
    const c = spawnSync(process.execPath, [path.join(f.fac, 'bin', 'factory-init.mjs'), '--check', f.p2], { encoding: 'utf8', env: { ...f.env, STUB_FAIL: 'npx' } });
    const cg = section(c.stdout, 'codegraph').join('\n');
    assert.match(cg, /WARN CODEGRAPH_PIN pre-warmed none, factory pins 1\.6\.7/);
    assert.match(cg, /WARN CODEGRAPH_MCP_PROBE 1\.6\.7: server exited/);
  } finally { f.cleanup(); }
});

test('--sync: claude failure fails the sync (exit 1) with the command as fix; invalid settings JSON untouched', () => {
  const f = cgFixture();
  try {
    const r = spawnSync(process.execPath, [path.join(f.fac, 'bin', 'factory-init.mjs'), '--sync', f.p2], { encoding: 'utf8', env: { ...f.env, STUB_FAIL: 'claude' } });
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stdout, /CLAUDE_FAILED claude plugin marketplace add \.\.\/factory --scope local/);
    assert.equal(f.stub.calls().filter((c) => c.startsWith('claude')).length, 1, 'stops after the first failure');
    const sp = path.join(f.p2, '.claude', 'settings.json');
    fs.writeFileSync(sp, '{ broken');
    const r2 = run(f, ['--sync', f.p2]);
    assert.equal(r2.status, 1);
    assert.match(r2.stdout, /INVALID_JSON \.claude\/settings\.json/);
    assert.equal(fs.readFileSync(sp, 'utf8'), '{ broken');
  } finally { f.cleanup(); }
});

test('checkClaude: absolute marketplace path fails; plugin.json agents vs files', () => {
  const f = cgFixture();
  try {
    const sp = path.join(f.p2, '.claude', 'settings.json');
    assert.match(checkClaude(f.fac, f.p2)[0].line, /^CLAUDE_SETTINGS_MISSING/);
    for (const p of ['/abs/.factory', 'C:/x/.factory', 'C:\\x\\.factory']) {
      write(sp, JSON.stringify({ extraKnownMarketplaces: { 'opencode-agents': { source: { source: 'directory', path: p } } }, enabledPlugins: { 'opencode-agents@opencode-agents': true } }));
      const it = checkClaude(f.fac, f.p2);
      assert.equal(it[0].level, 'fail', p);
      assert.match(it[0].line, /^ABSOLUTE_MARKETPLACE_PATH opencode-agents/);
    }
    write(sp, JSON.stringify({ extraKnownMarketplaces: { 'opencode-agents': { source: { source: 'directory', path: './.factory' } } }, enabledPlugins: { 'opencode-agents@opencode-agents': true } }));
    assert.deepEqual(checkClaude(f.fac, f.p2).map((i) => i.level), ['ok']);
    write(path.join(f.fac, '.claude-plugin', 'plugin.json'), JSON.stringify({ agents: ['./claude/agents/a.md', './claude/agents/gone.md'] }));
    write(path.join(f.fac, 'claude', 'agents', 'a.md'), 'a\n');
    write(path.join(f.fac, 'claude', 'agents', 'extra.md'), 'x\n');
    const lines = checkClaude(f.fac, f.p2).map((i) => `${i.level} ${i.line.split(' ').slice(0, 2).join(' ')}`);
    assert.deepEqual(lines, ['fail PLUGIN_AGENT_MISSING ./claude/agents/gone.md', 'warn PLUGIN_AGENT_UNLISTED claude/agents/extra.md']);
  } finally { f.cleanup(); }
});

test('checkClaude on the real factory: every plugin.json agent exists and is listed', () => {
  const fac = path.resolve(BIN, '..');
  const it = checkClaude(fac, fac).filter((i) => /^PLUGIN_AGENT/.test(i.line));
  assert.deepEqual(it, []);
});

test('checkCodegraph: injected probe, pin compare, no pin skips', () => {
  const f = cgFixture();
  try {
    let asked = null;
    const ok = (pin) => { asked = pin; return { ok: true, msg: 'initialize answered in 5 ms' }; };
    const m = JSON.parse(fs.readFileSync(path.join(f.prj, MANIFEST), 'utf8'));
    write(path.join(f.prj, MANIFEST), manifestText(m.factorySha, PIN, m.files));
    assert.deepEqual(checkCodegraph(f.fac, f.prj, ok).map((i) => i.level), ['ok']);
    assert.equal(asked, PIN);
    write(path.join(f.prj, MANIFEST), manifestText(m.factorySha, '1.0.0', m.files));
    const it = checkCodegraph(f.fac, f.prj, () => ({ ok: false, msg: 'no initialize response within 25000 ms' }));
    assert.deepEqual(it.map((i) => i.level), ['warn', 'warn']);
    assert.match(it[1].fix.join('\n'), /npm i -g @colbymchenry\/codegraph@1\.6\.7/);
    write(path.join(f.fac, 'opencode.json'), '{}\n');
    assert.match(checkCodegraph(f.fac, f.prj, () => assert.fail('probed'))[0].line, /^SKIP codegraph/);
  } finally { f.cleanup(); }
});

test('which: finds executables on PATH only', { skip: isWin && 'POSIX modes' }, () => {
  const f = fixture();
  try {
    assert.equal(which('claude', { PATH: f.stub.bin }), path.join(f.stub.bin, 'claude'));
    assert.equal(which('nope', { PATH: f.stub.bin }), null);
    fs.chmodSync(path.join(f.stub.bin, 'npx'), 0o644);
    assert.equal(which('npx', { PATH: f.stub.bin }), null, 'not executable');
  } finally { f.cleanup(); }
});

test('which on win32: PATHEXT shim wins over the extensionless sh shim', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'which-win-'));
  try {
    fs.writeFileSync(path.join(d, 'npx'), '#!/bin/sh\n');
    // PATHEXT case on disk: Windows matches case-insensitively, the Linux test host does not.
    fs.writeFileSync(path.join(d, 'npx.CMD'), '@echo off\r\n');
    assert.equal(which('npx', { PATH: d, PATHEXT: '.COM;.EXE;.BAT;.CMD' }, 'win32'), path.join(d, 'npx.CMD'));
    fs.rmSync(path.join(d, 'npx.CMD'));
    assert.equal(which('npx', { PATH: d, PATHEXT: '.COM;.EXE;.BAT;.CMD' }, 'win32'), null);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------------------
// --install-tools (BOOT-006): local HTTP server fixture, no real network.
// ---------------------------------------------------------------------------
const KEY = `${process.platform}-${process.arch}`;
async function rtkServer(t, { version = '1.3.0', lockSha, sumsSha, sumsName } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-rtk-test-'));
  const src = path.join(root, 'src', 'rtk-oss-test'), www = path.join(root, 'www'), fac = path.join(root, 'factory'), home = path.join(root, 'home');
  write(path.join(src, 'rtk'), `#!/bin/sh\necho "rtk ${version}"\n`);
  fs.chmodSync(path.join(src, 'rtk'), 0o755);
  write(path.join(src, 'README.md'), 'r\n');
  fs.mkdirSync(www);
  const file = 'rtk-oss-test.tar.gz';
  assert.equal(spawnSync('tar', ['-czf', path.join(www, file), '-C', path.dirname(src), 'rtk-oss-test']).status, 0);
  const real = sha256(fs.readFileSync(path.join(www, file)));
  fs.writeFileSync(path.join(www, 'checksums.txt'), `${'0'.repeat(64)}  other.zip\n${sumsSha ?? real}  ${sumsName ?? file}\n`);
  write(path.join(fac, 'tools.lock.json'), JSON.stringify({ tools: { rtk: { version: '1.3.0', assets: { [KEY]: { file, sha256: lockSha ?? real } } } } }));
  const hits = [];
  const server = http.createServer((req, res) => {
    hits.push(req.url);
    const p = path.join(www, path.basename(req.url));
    if (!fs.existsSync(p)) { res.statusCode = 404; return res.end(); }
    res.end(fs.readFileSync(p));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${server.address().port}/dl`;
  const dest = path.join(home, '.local', 'bin', 'rtk');
  const install = (extra = {}) => installTools({ factory: fac, home, env: { PATH: '/usr/bin:/bin' }, base, ...extra });
  return { fac, home, www, hits, dest, install, file };
}
const quiet = async (fn) => {
  const { log, error } = console;
  const out = [];
  console.log = console.error = (...a) => out.push(a.join(' '));
  try { return { code: await fn(), out: out.join('\n') }; } finally { Object.assign(console, { log, error }); }
};
const noWin = isWin && 'POSIX tar.gz + sh fixture';

test('--install-tools: downloads, verifies both hashes, installs 0755, then no-op', { skip: noWin }, async (t) => {
  const s = await rtkServer(t);
  const r = await quiet(() => s.install());
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(s.hits.sort(), ['/dl/checksums.txt', `/dl/${s.file}`]);
  assert.equal(fs.statSync(s.dest).mode & 0o777, 0o755);
  assert.equal(spawnSync(s.dest, ['--version'], { encoding: 'utf8' }).stdout.trim(), 'rtk 1.3.0');
  assert.match(r.out, /matches tools\.lock\.json and checksums\.txt/);
  assert.match(r.out, /NOTE .* is not on PATH/);
  assert.deepEqual(fs.readdirSync(path.dirname(s.dest)), ['rtk'], 'no temp files left');
  s.hits.length = 0;
  const r2 = await quiet(() => s.install());
  assert.equal(r2.code, 0);
  assert.match(r2.out, /already installed/);
  assert.deepEqual(s.hits, [], 'no download when the pinned version is installed');
  // On PATH: no hint.
  const r3 = await quiet(() => s.install({ env: { PATH: `${path.dirname(s.dest)}:/usr/bin` } }));
  assert.doesNotMatch(r3.out, /NOTE/);
});

test('--install-tools: lock mismatch, checksums mismatch, missing entry, 404 -> exit 1, nothing installed', { skip: noWin }, async (t) => {
  for (const [opts, re] of [
    [{ lockSha: 'a'.repeat(64) }, /CHECKSUM_MISMATCH .*tools\.lock\.json a{64}/],
    [{ sumsSha: 'b'.repeat(64) }, /CHECKSUM_MISMATCH .*checksums\.txt b{64}/],
    [{ sumsName: 'rtk-oss-other.tar.gz' }, /CHECKSUM_MISMATCH .*checksums\.txt no entry/],
  ]) {
    const s = await rtkServer(t, opts);
    const r = await quiet(() => s.install());
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, re);
    assert.match(r.out, /nothing installed/);
    assert.ok(!fs.existsSync(path.join(s.home, '.local')), 'nothing written under HOME');
  }
  const s = await rtkServer(t);
  fs.rmSync(path.join(s.www, 'checksums.txt'));
  const r = await quiet(() => s.install());
  assert.equal(r.code, 1);
  assert.match(r.out, /download failed: GET .*checksums\.txt: HTTP 404; nothing installed/);
  assert.ok(!fs.existsSync(path.join(s.home, '.local')));
});

test('--install-tools: binary reporting another version is rejected before placing it', { skip: noWin }, async (t) => {
  const s = await rtkServer(t, { version: '9.9.9' });
  const r = await quiet(() => s.install());
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /does not report version 1\.3\.0/);
  assert.ok(!fs.existsSync(s.dest));
});

test('--install-tools: existing rtk of another version is kept unless --force', { skip: noWin }, async (t) => {
  const s = await rtkServer(t);
  write(s.dest, '#!/bin/sh\necho "rtk 1.2.0"\n');
  fs.chmodSync(s.dest, 0o755);
  const before = fs.readFileSync(s.dest);
  const r = await quiet(() => s.install());
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /exists and is not rtk-oss 1\.3\.0 \(its --version: rtk 1\.2\.0\); nothing installed/);
  assert.match(r.out, /--install-tools --force/);
  assert.deepEqual(s.hits, [], 'no download');
  assert.deepEqual(fs.readFileSync(s.dest), before, 'existing rtk untouched');
  // Unrelated tool without --version output: same refusal.
  write(s.dest, '#!/bin/sh\nexit 3\n');
  assert.match((await quiet(() => s.install())).out, /its --version: no output/);
  const f = await quiet(() => s.install({ force: true }));
  assert.equal(f.code, 0, f.out);
  assert.equal(spawnSync(s.dest, ['--version'], { encoding: 'utf8' }).stdout.trim(), 'rtk 1.3.0');
});

test('exec on win32: cmd.exe metachars are refused without spawning', () => {
  for (const a of ['a"b', '%PATH%', 'x^y', 'a&b', 'a|b', 'a<b', 'a>b', '!X!']) {
    const r = exec('C:\\bin\\claude.cmd', ['plugin', a], { platform: 'win32' });
    assert.equal(r.status, null, a);
    assert.match(r.error.message, /refused to run through cmd\.exe/, a);
  }
  assert.match(exec('C:\\a%b\\npx.cmd', [], { platform: 'win32' }).error.message, /refused/, 'cmd path checked too');
});

test('mcpProbe: npx missing or unsafe on win32 -> not ok, no spawn', () => {
  assert.deepEqual(mcpProbe('1.0.0', 1000, null), { ok: false, msg: 'npx not on PATH' });
  assert.match(mcpProbe('1.0.0', 1000, 'C:\\a%b\\npx.cmd', 'win32').msg, /refused to run through cmd\.exe/);
});

test('checkClaude: global rtk hook + enabled plugin rtk hook -> DUPLICATE_RTK_HOOK (fake HOME)', () => {
  const f = cgFixture();
  const home = path.join(f.p2, 'fake-home');
  try {
    write(path.join(f.p2, '.claude', 'settings.json'), JSON.stringify({ extraKnownMarketplaces: { 'opencode-agents': { source: { source: 'directory', path: './.factory' } } }, enabledPlugins: { 'opencode-agents@opencode-agents': true } }));
    const gs = path.join(home, '.claude', 'settings.json');
    const dup = () => checkClaude(f.fac, f.p2, home).filter((i) => /^DUPLICATE_RTK_HOOK/.test(i.line));
    write(gs, JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'rtk hook claude' }] }] } }));
    assert.equal(globalRtkHook(home), true);
    write(gs, JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: '~/.claude/hooks/rtk-rewrite.sh' }] }] } }));
    assert.equal(globalRtkHook(home), true, 'older rtk-rewrite wrapper counts as a global rtk hook');
    write(gs, JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'rtk hook claude' }] }] } }));
    assert.deepEqual(dup(), [], 'factory without the plugin rtk hook: no warning');
    write(path.join(f.fac, 'claude', 'hooks.json'), JSON.stringify({ hooks: { PreToolUse: [{ hooks: [{ type: 'command', command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/claude/hooks/rtk-hook.mjs'] }] }] } }));
    const d = dup();
    assert.equal(d.length, 1);
    assert.equal(d[0].level, 'warn');
    assert.match(d[0].fix.join('\n'), /rtk init -g --uninstall/);
    write(gs, JSON.stringify({ hooks: { PreToolUse: [{ hooks: [{ type: 'command', command: '/home/u/.local/bin/rtk', args: ['hook', 'claude'] }] }] } }));
    assert.equal(dup().length, 1, 'absolute path + args form');
    for (const g of ['{}', 'not json', JSON.stringify({ hooks: { PreToolUse: [{ hooks: [{ command: 'rtk gain' }] }] } })]) {
      write(gs, g);
      assert.deepEqual(dup(), [], g);
    }
    write(gs, JSON.stringify({ hooks: { PreToolUse: [{ hooks: [{ command: 'rtk hook claude' }] }] } }));
    write(path.join(f.p2, '.claude', 'settings.json'), JSON.stringify({ enabledPlugins: { 'opencode-agents@opencode-agents': false } }));
    assert.deepEqual(dup(), [], 'plugin disabled');
  } finally { f.cleanup(); }
});

test('--install-tools: unsupported platform (win32 arm64) -> clear message, exit 1, no download', async (t) => {
  let fetched = false;
  const orig = globalThis.fetch;
  globalThis.fetch = () => { fetched = true; throw new Error('no network in tests'); };
  t.after(() => { globalThis.fetch = orig; });
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-rtk-unsup-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  // Real lock: Windows arm64 has no rtk-oss asset (ADR-0005 decision 6).
  const r = await quiet(() => installTools({ platform: 'win32', arch: 'arm64', home, env: {} }));
  assert.equal(r.code, 1);
  assert.match(r.out, /UNSUPPORTED rtk-oss 1\.3\.0 has no build for win32-arm64 .*nothing installed/);
  assert.equal(fetched, false);
  assert.deepEqual(fs.readdirSync(home), []);
});

test('real tools.lock.json: rtk-oss 1.3.0 assets for every supported target, sha256 hex', () => {
  const rtk = JSON.parse(fs.readFileSync(path.join(BIN, '..', 'tools.lock.json'), 'utf8')).tools.rtk;
  assert.equal(rtk.edition, 'rtk-oss');
  assert.deepEqual(Object.keys(rtk.assets).sort(), ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64', 'win32-x64']);
  for (const a of Object.values(rtk.assets)) {
    assert.match(a.file, /^rtk-oss-/);
    assert.match(a.sha256, /^[0-9a-f]{64}$/);
  }
});

// AC-4: --install-tools only runs from the explicit CLI flag; hook code paths never reach it.
test('--install-tools is never reachable from hook mode (source grep)', () => {
  const src = fs.readFileSync(path.join(BIN, 'factory-init.mjs'), 'utf8');
  const calls = [...src.matchAll(/installTools\(/g)].map((m) => src.slice(src.lastIndexOf('\n', m.index) + 1, src.indexOf('\n', m.index)).trim());
  assert.deepEqual(calls, [
    "export const MODES = { '--check': (opts) => check(opts), '--sync': (opts) => sync(opts), '--install-tools': (opts) => installTools({ force: opts.force }) };",
    'export async function installTools({ factory = FACTORY_ROOT, platform = process.platform, arch = process.arch, home = os.homedir(), env = process.env, base, force = false } = {}) {',
  ]);
  const body = (name) => { const i = src.indexOf(`export function ${name}(`); return src.slice(i, src.indexOf('\n}\n', i)); };
  for (const fn of ['hookSync', 'sync']) assert.doesNotMatch(body(fn), /installTools|fetch\(|--install-tools/, fn);
  assert.doesNotMatch(body('hookSync'), /MODES/);
});

// BOOT-021 AC-2: --global is explicit only; hook mode never passes or sets it (parseArgs rejects --hook --global).
test('--global is never reachable from hook mode (source grep)', () => {
  const src = fs.readFileSync(path.join(BIN, 'factory-init.mjs'), 'utf8');
  const body = (name) => { const i = src.indexOf(`export function ${name}(`); return src.slice(i, src.indexOf('\n}\n', i)); };
  assert.doesNotMatch(body('hookSync'), /global/i);
  assert.match(body('hookSync'), /sync\(\{ \.\.\.opts, hook: true, notes \}\)/);
  assert.match(body('parseArgs'), /if \(out\.global && out\.hook\) return/);
});

const globalEnv = (f, extra = {}) => ({ ...f.env, ...extra });
const runG = (f, args, env = f.env) => spawnSync(process.execPath, [path.join(f.fac, 'bin', 'factory-init.mjs'), ...args], { encoding: 'utf8', env });

// BOOT-019 add-on: factory-shipped skills verify the factory copy; a stale user-scope copy only warns.
test('checkSkills: factory copy first, STALE_GLOBAL_SKILL warns for a differing user copy (fake HOME)', () => {
  const f = fixture();
  try {
    const env = { OPENCODE_SKILLS_DIR: f.oc };
    const get = () => checkSkills(f.fac, f.home, env);
    const stale = get().filter((i) => i.line.startsWith('STALE_GLOBAL_SKILL'));
    assert.deepEqual(stale.map((i) => [i.level, i.line.split(' ')[1]]), [['warn', 's-shadow']]);
    assert.match(stale[0].fix, process.platform === 'win32' ? /^rmdir \/s \/q / : /^rm -r /);
    assert.ok(get().some((i) => i.line === 'OK s-shadow'));
    // User copy equal to the pin: no warning. Factory copy drifted: DRIFT on the factory path.
    write(path.join(f.oc, 's-shadow', 'SKILL.md'), 'shadow\n');
    assert.ok(!get().some((i) => i.line.startsWith('STALE_GLOBAL_SKILL')));
    write(path.join(f.fac, '.opencode', 'skills', 's-shadow', 'SKILL.md'), 'bad\n');
    const d = get().find((i) => i.line.startsWith('DRIFT s-shadow'));
    assert.match(d.fix, /git -C .* checkout -- \.opencode\/skills\/s-shadow\/SKILL\.md/);
    // Not shipped by the factory: user dir still first (s-drift unchanged).
    assert.ok(get().some((i) => i.line.startsWith('DRIFT s-drift')));
    // No OPENCODE_SKILLS_DIR: user skills live under the global dir (OPENCODE_CONFIG_DIR honoured).
    write(path.join(f.fac, '.opencode', 'skills', 's-shadow', 'SKILL.md'), 'shadow\n');
    const cfg = path.join(f.root, 'cfg');
    const env2 = { OPENCODE_CONFIG_DIR: cfg };
    write(path.join(cfg, 'skills', 's-shadow', 'SKILL.md'), 'old\n');
    const stale2 = () => checkSkills(f.fac, f.home, env2).find((i) => i.line.startsWith('STALE_GLOBAL_SKILL'));
    assert.ok(stale2().line.includes(path.join(cfg, 'skills', 's-shadow', 'SKILL.md')));
    assert.match(stale2().fix, process.platform === 'win32' ? /^rmdir \/s \/q / : /^rm -r /, 'not ours: delete');
    write(path.join(cfg, GLOBAL_MANIFEST), JSON.stringify({ factorySha: 'nogit', files: { 'skills/s-shadow/SKILL.md': sha256('shadow\n') } }));
    assert.match(stale2().fix, /--sync --global$/, 'placed by --sync --global: re-sync');
  } finally { f.cleanup(); }
});

// BOOT-019: every duplicate-global-wiring detector against a fake HOME; warnings only.
test('checkGlobal: each duplicate global wiring detector (fake HOME)', () => {
  const f = syncFixture();
  try {
    const home = f.home, env = { XDG_CONFIG_HOME: path.join(home, '.config') };
    const oc = path.join(home, '.config', 'opencode');
    const lines = () => checkGlobal(f.fac, f.prj, home, env);
    assert.deepEqual(lines().map((i) => i.line), ['OK no duplicate global wiring']);
    assert.equal(globalDir(home, {}), path.join(home, '.config', 'opencode'));
    assert.equal(globalDir(home, { OPENCODE_CONFIG_DIR: '/x', XDG_CONFIG_HOME: '/y' }), '/x');
    // Legacy symlinks (factory-init.legacy.sh) and a copied dir overlapping factory names.
    let linked = true;
    fs.mkdirSync(oc, { recursive: true });
    try { fs.symlinkSync(path.join(f.fac, 'agents'), path.join(oc, 'agents'), 'junction'); } catch (e) { if (!(process.platform === 'win32' && e.code === 'EPERM')) throw e; linked = false; }
    write(path.join(oc, 'commands', 'c.md'), 'c\n');
    write(path.join(oc, 'commands', 'mine.md'), 'mine\n');
    write(path.join(oc, 'plugins', 'rtk.ts'), '// rtk\n');
    write(path.join(oc, 'opencode.json'), JSON.stringify({ mcp: { servers: { codegraph: { command: ['codegraph', 'serve'] }, jira: {} }, cg: { command: ['npx', '@colbymchenry/codegraph'] } } }));
    write(path.join(home, '.claude', 'plugins', 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: {
      'ponytail@ponytail': [{ scope: 'project', projectPath: '/p' }, { scope: 'user' }],
      'caveman@caveman': [{ scope: 'project', projectPath: '/p' }],
      'caveman-mode-short-answers@x': [{ scope: 'user' }],
    } }));
    write(path.join(home, '.claude', 'settings.json'), JSON.stringify({ enabledPlugins: { 'caveman@caveman': true, 'caveman-mode-short-answers@x': true } }));
    write(path.join(home, '.claude.json'), JSON.stringify({ mcpServers: { codegraph: { command: 'codegraph' }, other: { command: 'x' } }, projects: { '/p': { mcpServers: { codegraph: {} } } } }));
    const items = lines();
    const by = (tag) => items.filter((i) => i.line.startsWith(tag));
    assert.ok(items.every((i) => i.level === 'warn'), 'AC-3: warnings only');
    assert.ok(items.every((i) => i.fix), 'AC-2: every item has a fix');
    if (linked) assert.match(by('GLOBAL_OPENCODE_SYMLINK')[0].fix, process.platform === 'win32' ? /^rmdir / : /^rm /);
    assert.equal(by('GLOBAL_OPENCODE_SYMLINK').length, linked ? 1 : 0);
    assert.match(by('GLOBAL_OPENCODE_DIR')[0].line, /has 1 factory commands \(c\.md\)/, 'own mine.md not counted');
    assert.equal(by('GLOBAL_RTK_PLUGIN').length, 1);
    assert.deepEqual(by('GLOBAL_OPENCODE_CODEGRAPH').map((i) => i.fix.replace(/ from .*/, '')), ['remove mcp.servers.codegraph', 'remove mcp.cg']);
    assert.deepEqual(by('USER_SCOPE_PLUGIN').map((i) => i.fix.replace(/ from .*/, '')), ['remove enabledPlugins["caveman@caveman"]', 'claude plugin uninstall ponytail@ponytail --scope user']);
    assert.deepEqual(by('GLOBAL_CLAUDE_CODEGRAPH').map((i) => i.fix), ['claude mcp remove codegraph --scope user']);
    assert.equal(by('DUPLICATE_GLOBAL_COPY').length, 0, 'no global manifest');
    // AC-3 via CLI: duplicates alone never change the exit code.
    // treeHash follows no symlinks: hash the real dirs only.
    const before = [treeHash(path.join(home, '.claude')), treeHash(path.join(oc, 'commands')), treeHash(path.join(oc, 'plugins'))];
    const c = runG(f, ['--check', f.prj]);
    assert.match(c.stdout, /WARN USER_SCOPE_PLUGIN ponytail@ponytail/);
    assert.match(c.stdout, /fix: claude mcp remove codegraph --scope user/);
    assert.deepEqual([treeHash(path.join(home, '.claude')), treeHash(path.join(oc, 'commands')), treeHash(path.join(oc, 'plugins'))], before, '--check writes nothing in HOME');
    const noGlobal = runG(f, ['--check', f.prj], { ...f.env, HOME: f.root, USERPROFILE: f.root, XDG_CONFIG_HOME: path.join(f.root, 'none') });
    assert.equal(c.status, noGlobal.status, c.stdout);
  } finally { f.cleanup(); }
});

// BOOT-021: --sync --global copies owned OpenCode files into the user OpenCode dir with its own manifest.
test('--sync --global: copies + own manifest, idempotent, user files kept, orphans, --check flags duplicate', () => {
  const f = syncFixture();
  try {
    const oc = path.join(f.home, '.config', 'opencode');
    write(path.join(oc, 'opencode.json'), '{"theme":"mine"}\n'); // user's own: never overwritten
    write(path.join(oc, 'tui.json'), 'x\n'); // not owned: never touched
    const claudeBefore = fs.existsSync(path.join(f.home, '.claude')) ? treeHash(path.join(f.home, '.claude')) : null;
    const r = runG(f, ['--sync', '--global']);
    assert.equal(r.status, 0, r.stdout + r.stderr); // USER_FILE only: not a failure
    assert.match(r.stdout, /^WARN USER_FILE opencode\.json \(yours, skipped\)\n(?!  fix:)/m, 'no .bak fix for a user file');
    assert.doesNotMatch(r.stdout, /MODIFIED|\.bak/);
    assert.equal(fs.readFileSync(path.join(oc, 'opencode.json'), 'utf8'), '{"theme":"mine"}\n');
    assert.equal(fs.readFileSync(path.join(oc, 'tui.json'), 'utf8'), 'x\n');
    const owned = globalPlan(f.fac);
    assert.ok('agents/pm.md' in owned && 'plugins/p.js' in owned);
    for (const [rel, src] of Object.entries(owned)) if (rel !== 'opencode.json') assert.deepEqual(fs.readFileSync(path.join(oc, ...rel.split('/'))), fs.readFileSync(src), rel);
    const m = readManifest(oc, GLOBAL_MANIFEST);
    assert.ok(!('opencode.json' in m.files));
    assert.equal(m.files['agents/pm.md'], sha256('pm\n'));
    for (const [p, st] of lsTree(oc)) { assert.ok(!st.isSymbolicLink(), p); assert.doesNotMatch(p, /factory-tmp/); }
    // Only the OpenCode dir: no project files, no claude/npx, no ~/.claude writes.
    assert.deepEqual(f.stub.calls(), []);
    assert.equal(fs.existsSync(path.join(f.home, '.claude')) ? treeHash(path.join(f.home, '.claude')) : null, claudeBefore);
    // AC-3: idempotent (after the user moves their file away).
    fs.renameSync(path.join(oc, 'opencode.json'), path.join(oc, 'opencode.json.bak'));
    assert.equal(runG(f, ['--sync', '--global']).status, 0);
    const before = treeHash(oc);
    const r2 = runG(f, ['--sync', '--global']);
    assert.equal(r2.status, 0, r2.stdout);
    assert.deepEqual(counts(r2.stdout), [0, 0], r2.stdout);
    assert.equal(treeHash(oc), before);
    // Orphan: unmodified one removed, edited one kept.
    fs.rmSync(path.join(f.fac, 'commands', 'c.md'));
    fs.rmSync(path.join(f.fac, '.opencode', 'plugins', 'p.js'));
    fs.appendFileSync(path.join(oc, 'plugins', 'p.js'), '// edited\n');
    const r3 = runG(f, ['--sync', '--global']);
    assert.equal(r3.status, 0, r3.stdout);
    assert.ok(!fs.existsSync(path.join(oc, 'commands')));
    assert.ok(fs.existsSync(path.join(oc, 'plugins', 'p.js')));
    assert.match(r3.stdout, /ORPHAN plugins\/p\.js \(modified, not removed\)/);
    // AC-4: --check on a synced project flags the global copies; exit code unchanged.
    const c = runG(f, ['--check', f.prj]);
    assert.match(c.stdout, /WARN DUPLICATE_GLOBAL_COPY /);
    assert.doesNotMatch(c.stdout, /GLOBAL_OPENCODE_DIR|GLOBAL_OPENCODE_CODEGRAPH/, 'own copies are not legacy wiring');
  } finally { f.cleanup(); }
});

test('--sync --global: OPENCODE_CONFIG_DIR wins; legacy symlinked agents dir is never written through', () => {
  const f = syncFixture();
  try {
    const dir = path.join(f.root, 'custom-oc');
    const env = globalEnv(f, { OPENCODE_CONFIG_DIR: dir });
    const r = runG(f, ['--sync', '--global'], env);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.ok(readManifest(dir, GLOBAL_MANIFEST));
    assert.ok(!fs.existsSync(path.join(f.home, '.config', 'opencode')));
    // Old wiring: agents -> factory/agents. Files there match, but must not be adopted nor written.
    const oc = path.join(f.home, '.config', 'opencode');
    fs.mkdirSync(oc, { recursive: true });
    try { fs.symlinkSync(path.join(f.fac, 'agents'), path.join(oc, 'agents'), 'junction'); } catch (e) {
      if (process.platform === 'win32' && e.code === 'EPERM') return;
      throw e;
    }
    const facBefore = treeHash(f.fac);
    const r2 = runG(f, ['--sync', '--global']);
    assert.equal(r2.status, 1, r2.stdout);
    assert.match(r2.stdout, /ERROR agents\/pm\.md: resolves outside the OpenCode global dir/);
    assert.ok(!('agents/pm.md' in readManifest(oc, GLOBAL_MANIFEST).files));
    assert.equal(treeHash(f.fac), facBefore);
    // Global dir inside the factory: refused.
    assert.equal(runG(f, ['--sync', '--global'], globalEnv(f, { OPENCODE_CONFIG_DIR: path.join(f.fac, '.opencode') })).status, 2);
  } finally { f.cleanup(); }
});

test('--sync --global: a user file anywhere in the global dir is USER_FILE (warn, no fix), exit 0; project mode keeps MODIFIED', () => {
  const f = syncFixture();
  try {
    const oc = path.join(f.home, '.config', 'opencode');
    write(path.join(oc, 'agents', 'pm.md'), 'my own pm\n');
    const r = runG(f, ['--sync', '--global']);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /^WARN USER_FILE agents\/pm\.md \(yours, skipped\)$/m);
    assert.equal(fs.readFileSync(path.join(oc, 'agents', 'pm.md'), 'utf8'), 'my own pm\n');
    assert.ok(!('agents/pm.md' in readManifest(oc, GLOBAL_MANIFEST).files));
    // Once ours (in the manifest), an edit is MODIFIED with the .bak fix, as in project mode.
    fs.rmSync(path.join(oc, 'agents', 'pm.md'));
    assert.equal(runG(f, ['--sync', '--global']).status, 0);
    write(path.join(oc, 'agents', 'pm.md'), 'edited\n');
    const r2 = runG(f, ['--sync', '--global']);
    assert.equal(r2.status, 1);
    assert.match(r2.stdout, /MODIFIED agents\/pm\.md \(not overwritten\)\n  fix: node -e/);
    // Project mode: an unlisted pre-existing file is still MODIFIED.
    write(path.join(f.p2, '.opencode', 'agents', 'pm.md'), 'mine\n');
    const r3 = run(f, ['--sync', f.p2]);
    assert.equal(r3.status, 1);
    assert.match(r3.stdout, /MODIFIED \.opencode\/agents\/pm\.md/);
    assert.doesNotMatch(r3.stdout, /USER_FILE/);
  } finally { f.cleanup(); }
});

test('--sync --global: refuses a relative, HOME, root or HOME-ancestor target (exit 2, nothing written); prints target', () => {
  const f = syncFixture();
  try {
    const homeBefore = treeHash(f.home), rootBefore = fs.readdirSync(f.root).sort();
    const bad = [['OPENCODE_CONFIG_DIR', 'rel-oc'], ['OPENCODE_CONFIG_DIR', f.home], ['OPENCODE_CONFIG_DIR', path.parse(f.root).root],
      ['OPENCODE_CONFIG_DIR', f.root], ['XDG_CONFIG_HOME', 'rel-xdg']];
    for (const [k, v] of bad) {
      const r = spawnSync(process.execPath, [path.join(f.fac, 'bin', 'factory-init.mjs'), '--sync', '--global'], { encoding: 'utf8', cwd: f.root, env: globalEnv(f, { [k]: v }) });
      assert.equal(r.status, 2, `${k}=${v}: ${r.stdout}${r.stderr}`);
      assert.match(r.stderr, /refusing --sync --global into .*nothing written/);
      assert.equal(r.stdout, '');
    }
    assert.equal(treeHash(f.home), homeBefore);
    assert.deepEqual(fs.readdirSync(f.root).sort(), rootBefore, 'no relative dir created');
    const dir = path.join(f.root, 'ok-oc');
    const ok = runG(f, ['--sync', '--global'], globalEnv(f, { OPENCODE_CONFIG_DIR: dir }));
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);
    assert.ok(ok.stdout.startsWith(`target: ${dir}\n`), ok.stdout);
  } finally { f.cleanup(); }
});

test('--sync --global: opencode.json instructions point at the global copies; idempotent; project mode byte copy', () => {
  const f = syncFixture();
  try {
    const inst = '.opencode/plugins/caveman/rules/caveman-activate.md';
    const src = `${JSON.stringify({ autoupdate: false, instructions: [inst, 'docs/other.md'] }, null, 2)}\n`;
    write(path.join(f.fac, 'opencode.json'), src);
    write(path.join(f.fac, ...inst.split('/')), 'activate\n');
    const dir = path.join(f.root, 'g-oc');
    const env = globalEnv(f, { OPENCODE_CONFIG_DIR: dir });
    const r = runG(f, ['--sync', '--global'], env);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const out = fs.readFileSync(path.join(dir, 'opencode.json'));
    const abs = path.join(dir, 'plugins', 'caveman', 'rules', 'caveman-activate.md');
    const j = JSON.parse(out);
    assert.deepEqual(j.instructions, [abs.split(path.sep).join('/'), 'docs/other.md']);
    assert.equal(j.autoupdate, false);
    assert.ok(fs.existsSync(abs), 'rewritten path is the copied file');
    assert.equal(readManifest(dir, GLOBAL_MANIFEST).files['opencode.json'], sha256(out), 'manifest holds the written bytes');
    // Same transform on the compare side: no STALE rewrite, no MODIFIED.
    const r2 = runG(f, ['--sync', '--global'], env);
    assert.equal(r2.status, 0, r2.stdout);
    assert.deepEqual(counts(r2.stdout), [0, 0], r2.stdout);
    // Factory change: rewritten again (stale), not reported MODIFIED.
    write(path.join(f.fac, 'opencode.json'), src.replace('false', 'true'));
    const r3 = runG(f, ['--sync', '--global'], env);
    assert.equal(r3.status, 0, r3.stdout);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'opencode.json'))).autoupdate, true);
    // Project mode: byte copy, --check clean.
    assert.equal(run(f, ['--sync', f.p2]).status, 0);
    assert.equal(fs.readFileSync(path.join(f.p2, '.opencode', 'opencode.json'), 'utf8'), src.replace('false', 'true'));
    assert.ok(!checkManifest(f.fac, f.p2).some((i) => i.level === 'fail'));
    const b = Buffer.from(src);
    assert.equal(renderOwned('.opencode/opencode.json', b, 'project', f.p2), b);
    assert.equal(renderOwned('agents/pm.md', b, 'global', dir), b);
  } finally { f.cleanup(); }
});
