#!/usr/bin/env node
// factory-init.mjs — wires the opencode-agents factory into a project (ADR-0005).
// Node >= 22, stdlib only, no package.json (ADR-0004). Same code path on Linux, macOS, Windows.
//
// Usage:
//   node bin/factory-init.mjs --check [project]   read-only drift report (default project: .)
//   node bin/factory-init.mjs --sync [project]    write owned copies + create-only user files
//   node bin/factory-init.mjs --sync --hook [project]   trigger mode: quiet, always exits 0 (ADR-0005)
//   node bin/factory-init.mjs --help
//
// Exit codes: 0 = no drift / sync clean (warnings allowed), 1 = drift / sync left problems, 2 = usage error.
// Not implemented yet (later stories): Claude steps of --sync (BOOT-005),
// --install-tools (BOOT-006), --global. They are rejected as usage errors.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SCRIPT = fileURLToPath(import.meta.url);
export const FACTORY_ROOT = path.resolve(path.dirname(SCRIPT), '..');
export const MANIFEST = '.opencode/.factory-manifest.json';
const IS_WIN = process.platform === 'win32';

const USAGE = `Usage:
  node bin/factory-init.mjs --check [project]   read-only drift report (no writes)
  node bin/factory-init.mjs --sync [project]    copy OpenCode files into <project>/.opencode/,
                                                create .env/templates/.envrc if missing, update .gitignore
  node bin/factory-init.mjs --sync --hook [project]
                                                trigger mode: no stdout, one stderr line if anything
                                                changed or is wrong, always exit 0;
                                                FACTORY_NO_AUTOSYNC=1 makes it a read-only check
  node bin/factory-init.mjs --help

Exit codes: 0 = no drift / clean sync, 1 = drift / sync left problems, 2 = usage error.`;

// ---------------------------------------------------------------------------
// Arg parser. Add new modes to MODES.
// ---------------------------------------------------------------------------
export const MODES = { '--check': (opts) => check(opts), '--sync': (opts) => sync(opts) };

export function parseArgs(argv) {
  const out = { mode: null, project: null, hook: false, error: null };
  for (const a of argv) {
    if (a === '-h' || a === '--help') return { ...out, mode: '--help' };
    if (a === '--hook') { out.hook = true; continue; }
    if (a.startsWith('-')) {
      if (!(a in MODES)) return { ...out, error: `unknown option: ${a}` };
      if (out.mode) return { ...out, error: `only one mode allowed (got ${out.mode} and ${a})` };
      out.mode = a;
    } else {
      if (out.project) return { ...out, error: `unexpected argument: ${a}` };
      out.project = a;
    }
  }
  if (!out.mode) return { ...out, error: 'missing mode (e.g. --check)' };
  if (out.hook && out.mode !== '--sync') return { ...out, error: '--hook is only valid with --sync' };
  return { ...out, project: path.resolve(out.project ?? '.') };
}

// ---------------------------------------------------------------------------
// Hashing. Bytes as checked out (ADR-0005); lock hashes are LF bytes.
// ---------------------------------------------------------------------------
export const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const toLF = (buf) => Buffer.from(buf.toString('latin1').replaceAll('\r\n', '\n'), 'latin1');

// True if buf hashes to expected as-is, or after CRLF -> LF (a CRLF checkout of an LF-locked file).
export function hashMatches(buf, expected) {
  if (sha256(buf) === expected) return true;
  return buf.includes('\r\n') && sha256(toLF(buf)) === expected;
}

// Shell-quote for the user's shell. POSIX: single quotes, nothing expands inside. Windows (cmd/pwsh):
// double quotes; Windows paths cannot contain `"`, the escape only guards odd input.
// shortcut: pwsh still expands `$`/backtick and cmd `%VAR%` inside double quotes; upgrade to pwsh single quotes if paths with those chars show up.
export const q = (p, win = IS_WIN) => win
  ? (/[\s"'&;|<>()$`^%,]/.test(p) ? `"${p.replaceAll('"', '\\"')}"` : p)
  : (/^[\w@%+=:,./-]+$/.test(p) ? p : `'${p.replaceAll("'", "'\\''")}'`);
const selfCmd = (args) => `node ${q(SCRIPT)} ${args}`;

// ---------------------------------------------------------------------------
// Manifest: { factorySha, prewarmedPin?, files: { "<project-relative posix path>": sha256 } }
// prewarmedPin: codegraph version the last explicit --sync handled (never set by --hook).
// ---------------------------------------------------------------------------
export function readManifest(project) {
  try {
    const m = JSON.parse(fs.readFileSync(path.join(project, MANIFEST), 'utf8'));
    return m && typeof m.files === 'object' && m.files ? m : null;
  } catch {
    return null;
  }
}

// 'nogit' unless the factory is its own repo/submodule root: a plain copy inside a project repo would
// otherwise report the project's HEAD and look stale after every project commit.
export function factorySha(factory) {
  const r = spawnSync('git', ['-C', factory, 'rev-parse', '--show-toplevel', 'HEAD'], { encoding: 'utf8' });
  if (r.status !== 0) return 'nogit';
  const [top, sha] = r.stdout.trim().split('\n');
  try { return fs.realpathSync(top) === fs.realpathSync(factory) ? sha : 'nogit'; } catch { return 'nogit'; }
}

// Files --sync owns (ADR-0005 "What --sync does", step 1): project-relative path -> source path.
// Shared with --sync (BOOT-003).
// [source dir, project dir, recursive]. agents/ and commands/ copy *.md only (agents/ also holds skills-lock.json).
const PLAN_DIRS = [
  ['agents', '.opencode/agents', false],
  ['commands', '.opencode/commands', false],
  ['.opencode/skills', '.opencode/skills', true],
  ['.opencode/plugins', '.opencode/plugins', true],
];

// Editor/OS junk never shipped by the factory (tracked dotfiles like .graphify_version are kept).
const JUNK = /^(\.DS_Store|Thumbs\.db|\.git|node_modules)$|\.swp$|~$/;

function walk(dir, rel, recursive, out) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (JUNK.test(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (recursive) walk(p, `${rel}/${e.name}`, true, out); }
    else if (e.isFile() && (recursive || e.name.endsWith('.md'))) out.push([`${rel}/${e.name}`, p]);
  }
}

// Tracked files under the recursive PLAN_DIRS when the factory is its own git root, else null (walk).
function trackedFiles(factory) {
  if (factorySha(factory) === 'nogit') return null;
  const r = spawnSync('git', ['-C', factory, 'ls-files', '-z', '--', ...PLAN_DIRS.filter(([, , rec]) => rec).map(([s]) => s)], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.split('\0').filter(Boolean) : null;
}

export function plan(factory) {
  const files = [];
  const tracked = trackedFiles(factory);
  for (const [src, dst, recursive] of PLAN_DIRS) {
    const dir = path.join(factory, src);
    if (!fs.existsSync(dir)) continue;
    if (!recursive || !tracked) { walk(dir, dst, recursive, files); continue; }
    for (const t of tracked) {
      const p = path.join(factory, ...t.split('/'));
      // lstat: tracked-but-deleted files and symlinks are skipped, like walk().
      if (t.startsWith(`${src}/`) && fs.lstatSync(p, { throwIfNoEntry: false })?.isFile()) files.push([dst + t.slice(src.length), p]);
    }
  }
  const oc = path.join(factory, 'opencode.json');
  if (fs.existsSync(oc)) files.push(['.opencode/opencode.json', oc]);
  return Object.fromEntries(files.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

// Edited by the user: --sync leaves it alone, so the fix moves it to <file>.bak first (refuses to
// overwrite an existing .bak). Separate from the --sync command: PowerShell 5.1 has no `&&`.
const bakFix = (dst) => `node -e "const a=process.argv[1];fs.copyFileSync(a,a+'.bak',fs.constants.COPYFILE_EXCL);fs.rmSync(a)" ${q(dst)}`;

// Each check returns items: { level: 'ok'|'warn'|'fail', line, fix? }.
export function checkManifest(factory, project) {
  const sync = selfCmd(`--sync ${q(project)}`);
  const m = readManifest(project);
  if (!m) return [{ level: 'fail', line: `NO_MANIFEST ${MANIFEST}`, fix: sync }];
  const items = [];
  if (m.factorySha !== factorySha(factory)) items.push({ level: 'fail', line: `STALE_FACTORY_SHA ${m.factorySha}`, fix: sync });
  const owned = plan(factory);
  for (const [rel, src] of Object.entries(owned)) {
    const dst = path.join(project, ...rel.split('/'));
    const st = fs.statSync(dst, { throwIfNoEntry: false });
    if (!st?.isFile()) { items.push({ level: 'fail', line: `MISSING ${rel}${st ? ' (not a file)' : ''}`, fix: sync }); continue; }
    const d = sha256(fs.readFileSync(dst));
    if (d !== m.files[rel]) items.push({ level: 'fail', line: `MODIFIED ${rel}`, fix: [bakFix(dst), sync] });
    else if (d !== sha256(fs.readFileSync(src))) items.push({ level: 'fail', line: `STALE ${rel}`, fix: sync });
  }
  // No longer factory-owned: the project still works, so warn only (exit stays 0, like optional tools).
  for (const rel of Object.keys(m.files)) {
    if (!(rel in owned)) items.push({ level: 'warn', line: `ORPHAN ${rel} (in manifest, no longer shipped by the factory)`, fix: sync });
  }
  if (!items.some((i) => i.level === 'fail')) items.push({ level: 'ok', line: `OK ${Object.keys(m.files).length} owned files` });
  return items;
}

// ---------------------------------------------------------------------------
// Skills verify: port of bin/skills-verify (same lock, roots, order, statuses).
// ---------------------------------------------------------------------------
const globDirs = (base, sub = '') => {
  // Python glob '*': existing entries, hidden names skipped, sorted by full path.
  let names;
  try { names = fs.readdirSync(base); } catch { return []; }
  return names.filter((n) => !n.startsWith('.')).map((n) => path.join(base, n, sub))
    .filter((p) => fs.existsSync(p)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
};

export function skillRoots(factory, home = os.homedir(), env = process.env) {
  return [
    env.OPENCODE_SKILLS_DIR ?? path.join(home, '.config', 'opencode', 'skills'),
    path.join(factory, '.opencode', 'skills'),
    ...globDirs(path.join(home, '.claude', 'plugins', 'marketplaces'), 'skills'),
    ...globDirs(path.join(home, '.claude', 'skills', 'synced')),
  ];
}

function resolveSkill(roots, name) {
  for (const root of roots) {
    const p = path.join(root, name, 'SKILL.md');
    try { if (fs.statSync(p).isFile()) return p; } catch { /* not in this root */ }
  }
  return null;
}

export function checkSkills(factory, home, env) {
  const lockPath = path.join(factory, 'agents', 'skills-lock.json');
  const skills = JSON.parse(fs.readFileSync(lockPath, 'utf8')).skills ?? {};
  const roots = skillRoots(factory, home, env);
  const repin = 'or, if the new content is intended, update computedHash in agents/skills-lock.json';
  const items = [];
  let ok = 0, skip = 0;
  const names = Object.keys(skills).sort();
  for (const name of names) {
    // Name becomes a path segment under each root: no separators or traversal.
    if (/[\\/]/.test(name) || name.includes('..')) {
      items.push({ level: 'fail', line: `LOCK_ERROR invalid skill name ${JSON.stringify(name)}`, fix: 'fix the entry in agents/skills-lock.json' }); continue;
    }
    const { skillPath, computedHash } = skills[name];
    if (skillPath == null || computedHash == null) {
      items.push({ level: 'ok', line: `SKIP ${name} (built-in, not file-verifiable)` }); skip++; continue;
    }
    const found = resolveSkill(roots, name);
    const restore = (p) => p && p.startsWith(path.join(factory, '.opencode', 'skills') + path.sep)
      ? `git -C ${q(factory)} checkout -- ${path.relative(factory, p).split(path.sep).join('/')}`
      : `reinstall ${name} from ${skills[name].source} (${skills[name].sourceType}) ${repin}`;
    if (!found) { items.push({ level: 'fail', line: `MISSING ${name} (no installed SKILL.md found)`, fix: restore(null) }); continue; }
    const buf = fs.readFileSync(found);
    if (hashMatches(buf, computedHash)) { items.push({ level: 'ok', line: `OK ${name}` }); ok++; }
    else items.push({ level: 'fail', line: `DRIFT ${name} (expected ${computedHash}, got ${sha256(buf)})`, fix: restore(found) });
  }
  items.push({ level: 'ok', line: `summary: ${ok} ok, ${skip} skip, ${names.length - ok - skip} missing/drift` });
  return items;
}

// Vendored third-party files (skills-lock.json `vendored`): factory-relative path -> { upstreamPath, computedHash, ... }.
export function checkVendored(factory) {
  const vendored = JSON.parse(fs.readFileSync(path.join(factory, 'agents', 'skills-lock.json'), 'utf8')).vendored ?? {};
  const items = [];
  let ok = 0;
  const rels = Object.keys(vendored).sort();
  for (const rel of rels) {
    const { computedHash, upstreamPath, source, sha } = vendored[rel] ?? {};
    // Same guards as skill names: the key becomes a path under the factory.
    if (rel.includes('\\') || rel.includes('..') || path.isAbsolute(rel) || /^[a-zA-Z]:/.test(rel) || computedHash == null) {
      items.push({ level: 'fail', line: `LOCK_ERROR invalid vendored entry ${JSON.stringify(rel)}`, fix: 'fix the entry in agents/skills-lock.json' }); continue;
    }
    const p = path.join(factory, ...rel.split('/'));
    const fix = `git -C ${q(factory)} checkout -- ${q(rel)} (or re-vendor ${upstreamPath} from ${source}@${sha}; if the new content is intended, update computedHash in agents/skills-lock.json)`;
    if (!fs.statSync(p, { throwIfNoEntry: false })?.isFile()) { items.push({ level: 'fail', line: `MISSING ${rel}`, fix }); continue; }
    const buf = fs.readFileSync(p);
    if (hashMatches(buf, computedHash)) ok++;
    else items.push({ level: 'fail', line: `DRIFT ${rel} (expected ${computedHash}, got ${sha256(buf)})`, fix });
  }
  items.push({ level: 'ok', line: `summary: ${ok} ok, ${rels.length - ok} missing/drift/error` });
  return items;
}

// ---------------------------------------------------------------------------
// Tools: node, git, rtk vs tools.lock.json. Optional tools only warn.
// ---------------------------------------------------------------------------
export function parseVersion(s) {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(s ?? '');
  return m ? m.slice(1, 4).map(Number) : null;
}

export function cmpVersion(a, b) {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  return 0;
}

function toolVersion(cmd) {
  // No shell: git/rtk ship as .exe on Windows, which spawn resolves without PATHEXT.
  const r = spawnSync(cmd, ['--version'], { encoding: 'utf8', timeout: 10000 });
  return r.status === 0 ? (r.stdout || r.stderr).trim() : null;
}

const TOOL_FIX = {
  node: 'install Node.js 22 LTS or newer: https://nodejs.org/en/download',
  git: IS_WIN ? 'install Git for Windows: winget install --id Git.Git -e' : 'install git with your package manager (e.g. apt install git, brew install git)',
  rtk: selfCmd('--install-tools'),
};

export function checkTools(factory, probe = toolVersion) {
  const lock = JSON.parse(fs.readFileSync(path.join(factory, 'tools.lock.json'), 'utf8')).tools ?? {};
  const items = [];
  for (const [name, pin] of Object.entries(lock)) {
    const bad = pin.required ? 'fail' : 'warn';
    const raw = name === 'node' ? process.version : probe(name);
    const v = parseVersion(raw);
    const fix = TOOL_FIX[name];
    const want = pin.version ? `== ${pin.version}` : pin.min ? `>= ${pin.min}` : 'present';
    if (!raw) { items.push({ level: bad, line: `TOOL_MISSING ${name} (want ${want})`, fix }); continue; }
    const tooOld = pin.min && (!v || cmpVersion(v, parseVersion(pin.min)) < 0);
    const off = pin.version && (!v || cmpVersion(v, parseVersion(pin.version)) !== 0);
    if (tooOld || off) items.push({ level: bad, line: `TOOL_VERSION ${name} ${v ? v.join('.') : raw} (want ${want})`, fix });
    // `rtk --version` prints the same string for every edition, so pin.edition cannot be verified here.
    else items.push({ level: 'ok', line: `OK ${name} ${v ? v.join('.') : raw}${pin.edition ? ` (edition ${pin.edition} not verifiable)` : ''}` });
  }
  return items;
}

// ---------------------------------------------------------------------------
// --check: read-only. Add new probes to the sections list.
// ---------------------------------------------------------------------------
// tools: false skips the version probes (hook mode spawns nothing but git, ADR-0005 safeguard 4).
export function check({ project, factory = FACTORY_ROOT, home = os.homedir(), env = process.env, probe, tools = true, notes }) {
  const sections = [
    ...(tools ? [['tools', () => checkTools(factory, probe)]] : []),
    ['manifest', () => checkManifest(factory, project)],
    ['skills', () => checkSkills(factory, home, env)],
    ['vendored', () => checkVendored(factory)],
  ];
  const { failed, warned } = report(sections, notes);
  console.log(`check: ${failed} failed, ${warned} warnings`);
  return failed ? 1 : 0;
}

// Runs each [name, () => items] section and prints it; shared by --check and --sync.
// notes (optional) collects the warn/fail lines for the one-line hook report.
function report(sections, notes) {
  let failed = 0, warned = 0;
  for (const [name, run] of sections) {
    console.log(`== ${name} ==`);
    let items;
    try { items = run(); } catch (e) { items = [{ level: 'fail', line: `ERROR ${name}: ${e.message}` }]; }
    for (const it of items) {
      console.log(it.level === 'warn' ? `WARN ${it.line}` : it.line);
      // Multi-step fixes print one command per line, in order.
      if (it.fix) [it.fix].flat().forEach((f, i) => console.log(`  ${i ? 'then' : 'fix'}: ${f}`));
      if (it.level !== 'ok') notes?.push(it.line);
      if (it.level === 'fail') failed++;
      if (it.level === 'warn') warned++;
    }
  }
  return { failed, warned };
}

// ---------------------------------------------------------------------------
// --sync: the only writer (ADR-0005 "What --sync does", steps 1-5; Claude steps 6-7 are BOOT-005).
// Owned files are overwritten only while they still match the manifest; user files are create-only.
// ---------------------------------------------------------------------------
export const CODEGRAPH_PIN = /@colbymchenry\/codegraph@(\d+\.\d+\.\d+)(?=["'\s]|$)/;
export const GITIGNORE_HEADER = '# factory-init: generated from .factory (ADR-0005)';
export const GITIGNORE_LINES = ['/.env', ...PLAN_DIRS.map(([, d]) => `/${d}/`), '/.opencode/opencode.json', `/${MANIFEST}`];

// hook: called by a SessionStart/direnv/plugin trigger (ADR-0005 safeguards). Steps 1-5 are already
// owned-only/create-only, so hook mode only adds the codegraph pin report; Claude steps 6-7 (BOOT-005)
// must skip when hook is set.
export function sync({ project, factory = FACTORY_ROOT, platform = process.platform, hook = false, notes }) {
  const realProj = fs.realpathSync(project);
  const realFac = fs.realpathSync(factory);
  if (realProj === realFac) { console.error('factory-init: refusing to --sync the factory into itself'); return 2; }
  // An empty plan (wrong/partial factory) would turn every owned file into an orphan and delete it.
  if (!Object.keys(plan(factory)).length) {
    console.error(`factory-init: ${factory} ships no owned files (wrong or incomplete factory?); refusing to --sync, nothing written or deleted`);
    return 1;
  }
  const abs = (rel) => path.join(project, ...rel.split('/'));
  const lstat = (p) => fs.lstatSync(p, { throwIfNoEntry: false });
  // Nearest existing ancestor must resolve inside the project: a symlinked .opencode/ (old global
  // wiring) must not make us write into ~/.config/opencode or the factory.
  const under = (r, root) => r === root || r.startsWith(root + path.sep);
  const inside = (p) => {
    while (!fs.existsSync(p)) p = path.dirname(p);
    const r = fs.realpathSync(p);
    return under(r, realProj) && (!under(r, realFac) || under(realProj, realFac));
  };
  let written = 0, removed = 0;
  // Atomic: temp file + rename, so an interrupted run never leaves a half-written file.
  const put = (rel, buf) => {
    const dst = abs(rel);
    if (!inside(path.dirname(dst))) throw new Error(`${rel} resolves outside the project`);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    const tmp = `${dst}.factory-tmp-${process.pid}`;
    fs.writeFileSync(tmp, buf);
    try { fs.renameSync(tmp, dst); } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
    written++;
  };
  const self = selfCmd(`--sync ${q(project)}`);

  const owned = () => {
    const items = [];
    const old = readManifest(project) ?? { files: {} };
    const files = {};
    const plans = plan(factory);
    // Pre-warm is explicit-sync only (BOOT-005), so the manifest records the pin the last explicit --sync
    // handled; hook mode warns every session until one runs, even after it updated opencode.json.
    const pin = (p) => { try { return CODEGRAPH_PIN.exec(fs.readFileSync(p, 'utf8'))?.[1] ?? null; } catch { return null; } };
    const facPin = plans['.opencode/opencode.json'] ? pin(plans['.opencode/opencode.json']) : null;
    const prewarmedPin = hook ? old.prewarmedPin : facPin ?? undefined;
    if (hook && facPin && old.prewarmedPin !== facPin) items.push({ level: 'warn', line: `CODEGRAPH_PIN ${old.prewarmedPin ?? 'none'} -> ${facPin}: run ${self}`, fix: self });
    for (const [rel, src] of Object.entries(plans)) {
      const dst = abs(rel), had = old.files[rel];
      const buf = fs.readFileSync(src), want = sha256(buf);
      const st = lstat(dst);
      const keep = () => { if (had) files[rel] = had; };
      if (st && !st.isFile()) { items.push({ level: 'fail', line: `MISSING ${rel} (not a file, left as is)`, fix: [`move ${q(dst)} out of the way`, self] }); keep(); continue; }
      const cur = st && sha256(fs.readFileSync(dst));
      if (cur === want) { files[rel] = want; continue; }
      if (st && cur !== had) { items.push({ level: 'fail', line: `MODIFIED ${rel} (not overwritten)`, fix: [bakFix(dst), self] }); keep(); continue; }
      try { put(rel, buf); files[rel] = want; } catch (e) { items.push({ level: 'fail', line: `ERROR ${rel}: ${e.message}` }); keep(); }
    }
    // Orphans: owned before, no longer shipped. Remove only if unmodified; the manifest is project data, so
    // only paths under .opencode/ without '..' are ever touched.
    for (const [rel, had] of Object.entries(old.files)) {
      if (rel in plans) continue;
      if (!rel.startsWith('.opencode/') || rel.includes('\\') || rel.split('/').includes('..') || !inside(path.dirname(abs(rel)))) {
        items.push({ level: 'warn', line: `ORPHAN ${rel} (invalid manifest path, ignored)` }); continue;
      }
      const dst = abs(rel), st = lstat(dst);
      if (!st) continue;
      if (st.isFile() && sha256(fs.readFileSync(dst)) === had) {
        fs.rmSync(dst); removed++;
        const stop = [abs('.opencode'), project].map((p) => path.resolve(p));
        for (let d = path.resolve(path.dirname(dst)); !stop.includes(d) && d !== path.dirname(d); d = path.dirname(d)) { try { fs.rmdirSync(d); } catch { break; } }
        continue;
      }
      files[rel] = had;
      items.push({ level: 'warn', line: `ORPHAN ${rel} (modified, not removed)`, fix: `review and delete ${q(dst)}` });
    }
    const next = `${JSON.stringify({ factorySha: factorySha(factory), prewarmedPin, files }, null, 2)}\n`;
    let prev = null;
    try { prev = fs.readFileSync(abs(MANIFEST), 'utf8'); } catch { /* first sync */ }
    if (prev !== next) put(MANIFEST, next);
    items.push({ level: 'ok', line: `OK ${Object.keys(files).length} owned files` });
    return items;
  };

  const userFiles = () => {
    const items = [];
    const create = (rel, buf) => {
      if (lstat(abs(rel))) return;
      put(rel, buf);
      items.push({ level: 'ok', line: `CREATED ${rel}` });
    };
    const ex = path.join(factory, '.env.example');
    if (fs.existsSync(ex)) create('.env', fs.readFileSync(ex));
    const tpl = path.join(factory, 'templates');
    if (fs.existsSync(tpl) && !lstat(abs('templates'))) {
      const out = [];
      walk(tpl, 'templates', true, out);
      for (const [rel, src] of out) if (rel !== 'templates/envrc') create(rel, fs.readFileSync(src));
    }
    const envrc = path.join(tpl, 'envrc');
    if (platform !== 'win32' && fs.existsSync(envrc)) create('.envrc', fs.readFileSync(envrc));

    // .gitignore: append missing lines once, keep the user's bytes and line endings.
    let text = '';
    try { text = fs.readFileSync(abs('.gitignore'), 'utf8'); } catch { /* none yet */ }
    const have = new Set(text.split(/\r?\n/).map((l) => l.trim()));
    const add = [GITIGNORE_HEADER, ...GITIGNORE_LINES].filter((l) => !have.has(l));
    if (add.some((l) => l !== GITIGNORE_HEADER)) {
      const eol = text.includes('\r\n') ? '\r\n' : '\n';
      put('.gitignore', text + (text && !text.endsWith('\n') ? eol : '') + add.join(eol) + eol);
      items.push({ level: 'ok', line: `GITIGNORE +${add.length} lines` });
    }
    // check-ignore exits 1 when not ignored, 128 outside a git repo (nothing to protect there).
    if (lstat(abs('.env')) && spawnSync('git', ['-C', project, 'check-ignore', '-q', '.env']).status === 1) {
      items.push({ level: 'warn', line: 'ENV_NOT_IGNORED .env is not git-ignored (secrets could be committed)', fix: `remove the rule that un-ignores .env in ${q(abs('.gitignore'))}` });
    }
    return items;
  };

  const { failed, warned } = report([['opencode', owned], ['user files', userFiles]], notes);
  if (written || removed) notes?.unshift(`${written} written, ${removed} removed`);
  console.log(`sync: ${written} written, ${removed} removed, ${failed} failed, ${warned} warnings`);
  return failed ? 1 : 0;
}

// --sync --hook: never fails the session (always 0), stdout stays empty (SessionStart stdout can reach the
// model's context), and anything worth saying is one stderr line. FACTORY_NO_AUTOSYNC=1 -> read-only check.
export function hookSync(opts, env = process.env) {
  const notes = [];
  const { log, error } = console;
  console.log = () => {};
  console.error = (...a) => notes.push(a.join(' ').replace(/^factory-init: /, '').split('\n')[0]);
  const off = env.FACTORY_NO_AUTOSYNC === '1';
  try {
    if (!fs.statSync(opts.project, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`project is not a directory: ${opts.project}`);
    if (off) check({ ...opts, env, tools: false, notes });
    else sync({ ...opts, hook: true, notes });
  } catch (e) {
    notes.push(`error: ${e.message}`);
  } finally {
    Object.assign(console, { log, error });
  }
  if (notes.length) {
    const more = notes.length > 3 ? `; +${notes.length - 3} more` : '';
    const details = selfCmd(`${off ? '--check' : '--sync'} ${q(opts.project)}`);
    console.error(`factory-init${off ? ' (autosync off)' : ''}: ${notes.slice(0, 3).join('; ')}${more} (details: ${details})`);
  }
  return 0;
}

export function main(argv) {
  const opts = parseArgs(argv);
  if (opts.mode === '--help') { console.log(USAGE); return 0; }
  // Hook triggers must never fail the session (ADR-0005 safeguard): one stderr line, exit 0.
  if (opts.error && argv.includes('--hook')) { console.error(`factory-init: ${opts.error}`); return 0; }
  if (opts.error) { console.error(`factory-init: ${opts.error}\n${USAGE}`); return 2; }
  if (opts.hook) return hookSync(opts);
  if (!fs.statSync(opts.project, { throwIfNoEntry: false })?.isDirectory()) {
    console.error(`factory-init: project is not a directory: ${opts.project}`); return 2;
  }
  return MODES[opts.mode](opts);
}

// Node realpaths the main module, so compare realpaths: a symlinked launch (or macOS /var -> /private/var) must still run.
const launched = () => { try { return pathToFileURL(fs.realpathSync(process.argv[1])).href; } catch { return null; } };
if (process.argv[1] && launched() === import.meta.url) {
  process.exitCode = main(process.argv.slice(2));
}
