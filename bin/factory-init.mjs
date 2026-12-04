#!/usr/bin/env node
// factory-init.mjs — wires the opencode-agents factory into a project (ADR-0005).
// Node >= 22, stdlib only, no package.json (ADR-0004). Same code path on Linux, macOS, Windows.
//
// Usage:
//   node bin/factory-init.mjs --check [project]   read-only drift report (default project: .)
//   node bin/factory-init.mjs --sync [project]    write owned copies + create-only user files
//   node bin/factory-init.mjs --sync --hook [project]   trigger mode: quiet, always exits 0 (ADR-0005)
//   node bin/factory-init.mjs --sync --global     opt-in: copy the OpenCode files into the user OpenCode config dir
//   node bin/factory-init.mjs --install-tools     download + verify the pinned rtk-oss into the user PATH
//   node bin/factory-init.mjs --help
//
// Exit codes: 0 = no drift / sync clean (warnings allowed), 1 = drift / sync left problems, 2 = usage error.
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
                                                create .env/templates/.envrc if missing, update .gitignore,
                                                register the Claude Code plugin (local marketplace + project
                                                install), pre-warm codegraph and run codegraph init if missing
  node bin/factory-init.mjs --sync --hook [project]
                                                trigger mode: no stdout, one stderr line if anything
                                                changed or is wrong, always exit 0;
                                                FACTORY_NO_AUTOSYNC=1 makes it a read-only check;
                                                never runs claude, npx or any download
  node bin/factory-init.mjs --sync --global     opt-in: copy the same OpenCode files into the user OpenCode
                                                config dir ($OPENCODE_CONFIG_DIR, else $XDG_CONFIG_HOME/opencode,
                                                else ~/.config/opencode) with its own manifest; never by a hook
  node bin/factory-init.mjs --install-tools     download the pinned rtk-oss build, verify sha256 against
                                                tools.lock.json and upstream checksums.txt, install to
                                                ~/.local/bin (Linux/macOS) or %LOCALAPPDATA%\\Programs\\rtk (Windows);
                                                refuses to replace an existing rtk of another version
  node bin/factory-init.mjs --install-tools --force   same, replacing whatever rtk is at the destination
  node bin/factory-init.mjs --help

Exit codes: 0 = no drift / clean sync, 1 = drift / sync left problems, 2 = usage error.`;

// ---------------------------------------------------------------------------
// Arg parser. Add new modes to MODES.
// ---------------------------------------------------------------------------
// --install-tools is explicit only: hook mode accepts --sync alone (parseArgs) and sync() never calls it.
export const MODES = { '--check': (opts) => check(opts), '--sync': (opts) => sync(opts), '--install-tools': (opts) => installTools({ force: opts.force }) };

export function parseArgs(argv) {
  const out = { mode: null, project: null, hook: false, force: false, global: false, error: null };
  for (const a of argv) {
    if (a === '-h' || a === '--help') return { ...out, mode: '--help' };
    if (a === '--hook') { out.hook = true; continue; }
    if (a === '--force') { out.force = true; continue; }
    if (a === '--global') { out.global = true; continue; }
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
  if (out.force && out.mode !== '--install-tools') return { ...out, error: '--force is only valid with --install-tools' };
  // BOOT-021 AC-2: user-global writes are explicit only, never from a SessionStart/direnv trigger.
  if (out.global && out.hook) return { ...out, error: '--global is never run by a hook (run --sync --global by hand)' };
  if (out.global && out.mode !== '--sync') return { ...out, error: '--global is only valid with --sync' };
  if (out.global && out.project) return { ...out, error: '--global takes no project argument' };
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
export const manifestText = (sha, prewarmedPin, files) => `${JSON.stringify({ factorySha: sha, prewarmedPin, files }, null, 2)}\n`;

export function readManifest(project, rel = MANIFEST) {
  try {
    const m = JSON.parse(fs.readFileSync(path.join(project, rel), 'utf8'));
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
  const [top, sha] = r.stdout.trim().split(/\r?\n/);
  // .native: JS realpath keeps Windows 8.3 short names (RUNNER~1) while git prints the long form.
  try { return fs.realpathSync.native(top) === fs.realpathSync.native(factory) ? sha : 'nogit'; } catch { return 'nogit'; }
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

// --global (BOOT-021): user OpenCode config dir, same lookup as OpenCode and caveman (ADR-0005 BOOT-000).
export const GLOBAL_MANIFEST = '.factory-manifest.json';
export const globalDir = (home = os.homedir(), env = process.env) =>
  env.OPENCODE_CONFIG_DIR || path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'opencode');
// Same owned files, keyed relative to the global dir (`.opencode/agents/x.md` -> `agents/x.md`).
export const globalPlan = (factory) => Object.fromEntries(Object.entries(plan(factory)).map(([rel, src]) => [rel.slice('.opencode/'.length), src]));

// Bytes --sync writes for an owned file; --sync and --check hash the same output. mode: 'project' | 'global'.
// Global opencode.json: `.opencode/...` instructions are project-relative and would not resolve from the
// global dir, so they point at the absolute path of the global copy (forward slashes).
// shortcut: only `.opencode/` entries are rewritten (the only ones copied there); others are left as is.
export function renderOwned(rel, src, mode, targetDir) {
  if (mode !== 'global' || rel !== 'opencode.json') return src;
  let j;
  try { j = JSON.parse(src.toString('utf8')); } catch { return src; }
  if (!Array.isArray(j?.instructions)) return src;
  j.instructions = j.instructions.map((i) => (typeof i === 'string' && i.startsWith('.opencode/')
    ? path.join(path.resolve(targetDir), ...i.slice('.opencode/'.length).split('/')).split(path.sep).join('/') : i));
  return Buffer.from(`${JSON.stringify(j, null, 2)}\n`);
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
    else if (d !== sha256(renderOwned(rel, fs.readFileSync(src), 'project', project))) items.push({ level: 'fail', line: `STALE ${rel}`, fix: sync });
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
    env.OPENCODE_SKILLS_DIR ?? path.join(globalDir(home, env), 'skills'),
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
  // A stale user copy placed by --sync --global is refreshed by it; anything else is the user's to delete.
  const gdir = globalDir(home, env), gm = readManifest(gdir, GLOBAL_MANIFEST);
  const staleFix = (p) => (gm?.files?.[path.relative(gdir, p).split(path.sep).join('/')] !== undefined
    ? selfCmd('--sync --global')
    : IS_WIN ? `rmdir /s /q ${q(path.dirname(p))}` : `rm -r ${q(path.dirname(p))}`);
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
    // The factory copy is the pinned one the project loads: verify it first (diverges from legacy bin/skills-verify,
    // which searched the user dir first and reported a stale user copy as DRIFT).
    const facSkill = resolveSkill([roots[1]], name);
    const found = facSkill ?? resolveSkill(roots, name);
    const userSkill = facSkill && resolveSkill([roots[0]], name);
    if (userSkill && !hashMatches(fs.readFileSync(userSkill), computedHash)) {
      items.push({ level: 'warn', line: `STALE_GLOBAL_SKILL ${name} at ${userSkill} (differs from the factory pin; the project ships its own copy)`, fix: staleFix(userSkill) });
    }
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
// External commands (claude, npx): PATH lookup and spawn.
// ---------------------------------------------------------------------------
// Absolute path of cmd on PATH (PATHEXT on Windows), or null. Lets a missing tool become a hint, not a spawn error.
export function which(cmd, env = process.env, platform = process.platform) {
  const win = platform === 'win32';
  // win32: PATHEXT only; npm/Node also ship extensionless sh shims next to the .cmd that cmd.exe cannot run.
  const exts = win ? (env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean) : [''];
  for (const dir of (env.PATH ?? env.Path ?? '').split(win ? ';' : ':')) {
    if (!dir) continue;
    for (const e of exts) {
      const p = path.join(dir, cmd + e);
      try { if (fs.statSync(p).isFile()) { if (!win) fs.accessSync(p, fs.constants.X_OK); return p; } } catch { /* next */ }
    }
  }
  return null;
}

// Windows: npm installs claude/npx as .cmd shims, which spawn can only start through a shell (Node >= 20
// refuses .cmd without one; BOOT-000: raw spawn('npx') is ENOENT), so args are quoted with q() and joined.
// cmd is an absolute path from which(): cmd.exe would otherwise run a claude.cmd from the cwd first.
// cmd.exe ignores the \" escape and expands %VAR% (and !VAR! under delayed expansion) even inside quotes,
// so any arg with a cmd metachar is refused (no spawn) rather than escaped: our args are fixed words and
// paths, where these chars never occur legitimately, and a reject cannot be subtly wrong like an escaper.
export const WIN_UNSAFE = /["%^&|<>!]/;
export function exec(cmd, args, { cwd, timeout = 600000, platform = process.platform } = {}) {
  const o = { cwd, encoding: 'utf8', timeout, stdio: ['ignore', 'pipe', 'pipe'] };
  if (platform !== 'win32') return spawnSync(cmd, args, o);
  const bad = [cmd, ...args].find((a) => WIN_UNSAFE.test(a));
  if (bad !== undefined) return { status: null, error: new Error(`refused to run through cmd.exe: argument has one of " % ^ & | < > ! (${bad})`) };
  return spawnSync([cmd, ...args].map((a) => q(a, true)).join(' '), { ...o, shell: true });
}
const lastLine = (r) => (r.error?.message ?? `${r.stderr ?? ''}\n${r.stdout ?? ''}`).trim().split('\n').filter(Boolean).pop() ?? `exit ${r.status}`;

// ---------------------------------------------------------------------------
// Claude Code wiring + codegraph (BOOT-005). Owned keys in the committed project settings.
// ---------------------------------------------------------------------------
export const MARKETPLACE = 'opencode-agents';
export const PLUGIN = 'opencode-agents@opencode-agents';
export const CODEGRAPH_PIN = /@colbymchenry\/codegraph@(\d+\.\d+\.\d+)(?=["'\s]|$)/;
export function codegraphPin(factory) {
  try { return CODEGRAPH_PIN.exec(fs.readFileSync(path.join(factory, 'opencode.json'), 'utf8'))?.[1] ?? null; } catch { return null; }
}
const isAbs = (p) => path.isAbsolute(p) || /^[a-zA-Z]:[\\/]/.test(p) || p.startsWith('\\\\');

// True if ~/.claude/settings.json registers a hook that runs `rtk hook ...` (what `rtk init -g` writes) or an older `rtk-rewrite` script.
export function globalRtkHook(home) {
  let g = null;
  try { g = JSON.parse(fs.readFileSync(path.join(home, '.claude', 'settings.json'), 'utf8')); } catch { return false; }
  return Object.values(g?.hooks ?? {}).flat().flatMap((m) => m?.hooks ?? [])
    .some((h) => /\brtk(\.exe)?["']?\s+hook\b|rtk-rewrite/.test(`${h?.command ?? ''} ${[h?.args ?? []].flat().join(' ')}`));
}

export function checkClaude(factory, project, home = os.homedir()) {
  const items = [];
  const sp = path.join(project, '.claude', 'settings.json');
  const sync = selfCmd(`--sync ${q(project)}`);
  let s = null;
  try { s = JSON.parse(fs.readFileSync(sp, 'utf8')); } catch (e) {
    items.push(e.code === 'ENOENT'
      ? { level: 'warn', line: 'CLAUDE_SETTINGS_MISSING .claude/settings.json (plugin not wired for Claude Code)', fix: sync }
      : { level: 'fail', line: `INVALID_JSON .claude/settings.json (${e.message})`, fix: `fix the JSON in ${q(sp)}` });
  }
  if (s) {
    // marketplace add --scope project writes the absolute path into committed settings (BOOT-000).
    for (const [name, m] of Object.entries(s.extraKnownMarketplaces ?? {})) {
      const p = m?.source?.path;
      if (typeof p === 'string' && isAbs(p)) {
        items.push({ level: 'fail', line: `ABSOLUTE_MARKETPLACE_PATH ${name}: ${p} (machine-specific path in committed .claude/settings.json)`, fix: [`remove extraKnownMarketplaces.${name} from ${q(sp)}`, sync] });
      }
    }
    if (!s.extraKnownMarketplaces?.[MARKETPLACE] || s.enabledPlugins?.[PLUGIN] !== true) {
      items.push({ level: 'warn', line: `CLAUDE_SETTINGS_INCOMPLETE .claude/settings.json lacks the ${MARKETPLACE} marketplace or ${PLUGIN}`, fix: sync });
    }
    // The plugin's PreToolUse hook already pipes Bash through `rtk hook claude`; a global one runs it twice.
    let pluginHooks = '';
    try { pluginHooks = fs.readFileSync(path.join(factory, 'claude', 'hooks.json'), 'utf8'); } catch { /* no plugin hooks */ }
    if (s.enabledPlugins?.[PLUGIN] === true && pluginHooks.includes('rtk-hook') && globalRtkHook(home)) {
      const gs = path.join(home, '.claude', 'settings.json');
      items.push({ level: 'warn', line: `DUPLICATE_RTK_HOOK ${gs} has a global \`rtk hook\` and the ${PLUGIN} plugin runs its own`, fix: [
        `remove the \`rtk hook\` entry under hooks.PreToolUse in ${q(gs)}`,
        'or: rtk init -g --uninstall (also removes ~/.claude/RTK.md, its @RTK.md line in CLAUDE.md and the global OpenCode rtk plugin)',
      ] });
    }
  }
  // plugin.json `agents` must list files (a directory string fails validation; BOOT-000).
  const pj = path.join(factory, '.claude-plugin', 'plugin.json');
  if (fs.existsSync(pj)) {
    const listed = [JSON.parse(fs.readFileSync(pj, 'utf8')).agents ?? []].flat();
    const norm = new Set();
    for (const a of listed) {
      const rel = String(a).replace(/^\.\//, '');
      norm.add(rel);
      if (!fs.statSync(path.join(factory, ...rel.split('/')), { throwIfNoEntry: false })?.isFile()) {
        items.push({ level: 'fail', line: `PLUGIN_AGENT_MISSING ${a} (listed in .claude-plugin/plugin.json)`, fix: 'restore the file or remove it from plugin.json agents' });
      }
    }
    let files = [];
    try { files = fs.readdirSync(path.join(factory, 'claude', 'agents')).filter((n) => n.endsWith('.md')); } catch { /* none */ }
    for (const n of files.sort()) {
      if (!norm.has(`claude/agents/${n}`)) items.push({ level: 'warn', line: `PLUGIN_AGENT_UNLISTED claude/agents/${n} (not in plugin.json agents, not loaded)`, fix: 'add it to .claude-plugin/plugin.json agents' });
    }
  }
  if (!items.some((i) => i.level !== 'ok')) items.push({ level: 'ok', line: 'OK claude settings and plugin agents' });
  return items;
}

// Duplicate global wiring (BOOT-019, ADR-0005 migration step 11): leftovers of the pre-ADR global setup that
// double what the project copies and the factory plugin already load. Reads files only; warnings only.
// The global Claude rtk hook is DUPLICATE_RTK_HOOK in checkClaude.
export function checkGlobal(factory, project, home = os.homedir(), env = process.env) {
  const items = [];
  const json = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };
  const rmFile = (p) => (IS_WIN ? `del ${q(p)}` : `rm ${q(p)}`);
  const dir = globalDir(home, env);
  const gm = readManifest(dir, GLOBAL_MANIFEST);
  const mine = (rel) => gm?.files?.[rel] !== undefined;
  const owned = Object.keys(plan(factory));
  for (const n of ['agents', 'commands']) {
    const p = path.join(dir, n), st = fs.lstatSync(p, { throwIfNoEntry: false });
    if (st?.isSymbolicLink()) {
      items.push({ level: 'warn', line: `GLOBAL_OPENCODE_SYMLINK ${p} -> ${fs.readlinkSync(p)} (old factory-init.legacy.sh wiring, loaded in every project)`,
        fix: IS_WIN ? `rmdir ${q(p)} (cmd.exe; removes the link only, not its target)` : `rm ${q(p)} (removes the link only, not its target)` });
    } else if (st?.isDirectory()) {
      // Only names the factory also ships: a user's own global agents are not duplicates.
      const dup = fs.readdirSync(p).filter((f) => owned.includes(`.opencode/${n}/${f}`) && !mine(`${n}/${f}`)).sort();
      if (dup.length) items.push({ level: 'warn', line: `GLOBAL_OPENCODE_DIR ${p} has ${dup.length} factory ${n} (${dup.slice(0, 3).join(', ')}${dup.length > 3 ? ', ...' : ''}), also loaded from the project`, fix: `delete those files from ${q(p)} (keep any ${n} you wrote yourself)` });
    }
  }
  // BOOT-021 AC-4: --sync --global copies plus a synced project load every agent/skill/plugin twice.
  if (gm && readManifest(project)) {
    items.push({ level: 'warn', line: `DUPLICATE_GLOBAL_COPY ${dir} has ${Object.keys(gm.files).length} factory files from --sync --global and the project is also synced`,
      fix: `delete the files listed in ${q(path.join(dir, GLOBAL_MANIFEST))} from ${q(dir)}, then that manifest (or keep them and stop syncing projects)` });
  }
  const rtk = path.join(dir, 'plugins', 'rtk.ts');
  if (!mine('plugins/rtk.ts') && fs.lstatSync(rtk, { throwIfNoEntry: false })) {
    items.push({ level: 'warn', line: `GLOBAL_RTK_PLUGIN ${rtk} (rtk init -g --opencode; the project ships its own .opencode/plugins/rtk.ts)`,
      fix: [rmFile(rtk), 'or: rtk init -g --uninstall (also removes the global Claude rtk hook and ~/.claude/RTK.md)'] });
  }
  const ocj = path.join(dir, 'opencode.json');
  const oc = mine('opencode.json') ? null : json(ocj);
  // v2 `mcp.servers.<n>` and legacy `mcp.<n>` (both accepted, ADR-0005 BOOT-000).
  for (const [key, v] of [...Object.entries(oc?.mcp?.servers ?? {}).map(([k, x]) => [`mcp.servers.${k}`, x]), ...Object.entries(oc?.mcp ?? {}).filter(([k]) => k !== 'servers').map(([k, x]) => [`mcp.${k}`, x])]) {
    if (/codegraph/.test(`${key} ${JSON.stringify(v)}`)) items.push({ level: 'warn', line: `GLOBAL_OPENCODE_CODEGRAPH ${key} in ${ocj} (the project opencode.json pins its own)`, fix: `remove ${key} from ${q(ocj)}` });
  }
  // Claude Code: user-scope caveman/ponytail (installed_plugins.json v2: { plugins: { "<n>@<mkt>": [{ scope }] } })
  // and user enabledPlugins; the factory plugin pulls both per project as dependencies.
  const inst = json(path.join(home, '.claude', 'plugins', 'installed_plugins.json'))?.plugins ?? {};
  const gs = path.join(home, '.claude', 'settings.json');
  const enabled = json(gs)?.enabledPlugins ?? {};
  const userInst = (k) => [inst[k] ?? []].flat().some((i) => i?.scope === 'user');
  const keys = new Set([...Object.keys(inst).filter(userInst), ...Object.keys(enabled).filter((k) => enabled[k] === true)]);
  for (const k of [...keys].filter((x) => /^(caveman|ponytail)@/.test(x)).sort()) {
    items.push({ level: 'warn', line: `USER_SCOPE_PLUGIN ${k} (user scope; ${PLUGIN} installs it per project)`,
      fix: userInst(k) ? `claude plugin uninstall ${k} --scope user` : `remove enabledPlugins["${k}"] from ${q(gs)}` });
  }
  // User-scope MCP servers live in the top-level mcpServers of ~/.claude.json.
  for (const [k, v] of Object.entries(json(path.join(home, '.claude.json'))?.mcpServers ?? {})) {
    if (/codegraph/.test(`${k} ${JSON.stringify(v)}`)) items.push({ level: 'warn', line: `GLOBAL_CLAUDE_CODEGRAPH ${k} (user-scope MCP server in ~/.claude.json; the factory plugin ships codegraph)`, fix: `claude mcp remove ${q(k)} --scope user` });
  }
  if (!items.length) items.push({ level: 'ok', line: 'OK no duplicate global wiring' });
  return items;
}

// Spawns the pinned codegraph MCP server and waits for the JSON-RPC initialize response (cold npx start
// races the 30 s MCP timeout; BOOT-000). Runs in a child node so a sync caller gets control back as soon as
// the server answers. Returns { ok, msg }.
const PROBE_SRC = `
const { spawn } = require('node:child_process');
const [pin, ms, npx] = process.argv.slice(1);
const win = process.platform === 'win32';
const args = ['-y', '@colbymchenry/codegraph@' + pin, 'serve', '--mcp'];
const p = spawn(win ? ['"' + npx + '"', ...args].join(' ') : npx, win ? [] : args, { stdio: ['pipe', 'pipe', 'ignore'], shell: win });
const t0 = Date.now(); let out = '';
const done = (code, msg) => { console.log(msg); try { p.kill(); } catch {} process.exit(code); };
p.on('error', (e) => done(1, 'spawn npx failed: ' + e.code));
p.stdout.on('data', (d) => { out += d; if (out.includes('"result"')) done(0, 'initialize answered in ' + (Date.now() - t0) + ' ms'); });
p.on('close', (c) => done(1, 'server exited (' + c + ') before answering initialize'));
p.stdin.on('error', () => {});
p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'factory-init', version: '0' } } }) + '\\n');
setTimeout(() => done(1, 'no initialize response within ' + ms + ' ms'), +ms);
`;
// npx is resolved here (absolute path) so the child's cmd.exe never does a cwd-first lookup; pin is
// CODEGRAPH_PIN-validated semver, so only the npx path needs the cmd.exe metachar check.
export function mcpProbe(pin, ms = 25000, npx = which('npx'), platform = process.platform) {
  if (!npx) return { ok: false, msg: 'npx not on PATH' };
  if (platform === 'win32' && WIN_UNSAFE.test(npx)) return { ok: false, msg: `refused to run through cmd.exe: npx path has one of " % ^ & | < > ! (${npx})` };
  const r = spawnSync(process.execPath, ['-e', PROBE_SRC, pin, String(ms), npx], { encoding: 'utf8', timeout: ms + 5000 });
  return { ok: r.status === 0, msg: (r.stdout || r.error?.message || `exit ${r.status}`).trim() };
}

const npxFix = (pin, sync) => [
  `if it says "not found" or hangs: delete the @colbymchenry/codegraph entry under the _npx folder of \`npm config get cache\``,
  sync,
  `if it keeps failing: npm i -g @colbymchenry/codegraph@${pin}`,
];

export function checkCodegraph(factory, project, probe = mcpProbe) {
  const pin = codegraphPin(factory);
  if (!pin) return [{ level: 'ok', line: 'SKIP codegraph (no pinned @colbymchenry/codegraph in opencode.json)' }];
  const sync = selfCmd(`--sync ${q(project)}`);
  const items = [];
  const m = readManifest(project);
  if (m && m.prewarmedPin !== pin) items.push({ level: 'warn', line: `CODEGRAPH_PIN pre-warmed ${m.prewarmedPin ?? 'none'}, factory pins ${pin}`, fix: sync });
  const r = probe(pin);
  items.push(r.ok ? { level: 'ok', line: `OK codegraph ${pin} MCP ${r.msg}` } : { level: 'warn', line: `CODEGRAPH_MCP_PROBE ${pin}: ${r.msg}`, fix: npxFix(pin, sync) });
  return items;
}

// ---------------------------------------------------------------------------
// --check: read-only. Add new probes to the sections list.
// ---------------------------------------------------------------------------
// tools: false skips the version, Claude and MCP probes (hook mode spawns nothing but git, ADR-0005 safeguard 4).
export function check({ project, factory = FACTORY_ROOT, home = os.homedir(), env = process.env, probe, probeMcp, tools = true, notes }) {
  const sections = [
    ...(tools ? [['tools', () => checkTools(factory, probe)]] : []),
    ['manifest', () => checkManifest(factory, project)],
    // Hook mode (tools: false) stays quiet about Claude wiring: OpenCode-only projects have no settings.json.
    ...(tools ? [['claude', () => checkClaude(factory, project, home)], ['codegraph', () => checkCodegraph(factory, project, probeMcp)], ['global', () => checkGlobal(factory, project, home, env)]] : []),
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
// --sync: the only writer (ADR-0005 "What --sync does", steps 1-7; 6-7 explicit only).
// Owned files are overwritten only while they still match the manifest; user files are create-only.
// ---------------------------------------------------------------------------
export const GITIGNORE_HEADER = '# factory-init: generated from .factory (ADR-0005)';
export const GITIGNORE_LINES = ['/.env', ...PLAN_DIRS.map(([, d]) => `/${d}/`), '/.opencode/opencode.json', `/${MANIFEST}`];

// hook: called by a SessionStart/direnv/plugin trigger (ADR-0005 safeguards). Steps 1-5 are already
// owned-only/create-only, so hook mode only adds the codegraph pin report; steps 6-7 (claude, npx) are skipped.
// global (BOOT-021, explicit only): project becomes the user OpenCode config dir; only the owned-files step
// runs, with its own manifest at the dir root. Same MODIFIED/orphan/atomic rules; never by a hook (parseArgs).
export function sync({ project, factory = FACTORY_ROOT, platform = process.platform, hook = false, global = false, home = os.homedir(), env = process.env, notes }) {
  if (global) {
    project = globalDir(home, env);
    // A bad OPENCODE_CONFIG_DIR/XDG_CONFIG_HOME must not turn HOME or a root into the "global dir".
    const t = path.resolve(project), h = path.resolve(home);
    if (!path.isAbsolute(project) || t === path.parse(t).root || t === h || h.startsWith(t + path.sep)) {
      console.error(`factory-init: refusing --sync --global into ${project} (must be an absolute dir, not HOME, a filesystem root or an ancestor of HOME; check OPENCODE_CONFIG_DIR/XDG_CONFIG_HOME); nothing written`);
      return 2;
    }
    console.log(`target: ${t}`);
    fs.mkdirSync(project, { recursive: true });
  }
  // .native everywhere here: JS realpath keeps Windows 8.3 short names, so mixed forms would not compare.
  const realProj = fs.realpathSync.native(project);
  const realFac = fs.realpathSync.native(factory);
  const under = (r, root) => r === root || r.startsWith(root + path.sep);
  if (global ? under(realProj, realFac) : realProj === realFac) { console.error(`factory-init: refusing to --sync the factory into itself (${realProj})`); return 2; }
  const where = global ? 'the OpenCode global dir' : 'the project';
  const manifestRel = global ? GLOBAL_MANIFEST : MANIFEST;
  const getPlan = () => (global ? globalPlan(factory) : plan(factory));
  // An empty plan (wrong/partial factory) would turn every owned file into an orphan and delete it.
  if (!Object.keys(getPlan()).length) {
    console.error(`factory-init: ${factory} ships no owned files (wrong or incomplete factory?); refusing to --sync, nothing written or deleted`);
    return 1;
  }
  const abs = (rel) => path.join(project, ...rel.split('/'));
  const lstat = (p) => fs.lstatSync(p, { throwIfNoEntry: false });
  // Nearest existing ancestor must resolve inside the project: a symlinked .opencode/ (old global
  // wiring) must not make us write into ~/.config/opencode or the factory.
  const inside = (p) => {
    while (!fs.existsSync(p)) p = path.dirname(p);
    const r = fs.realpathSync.native(p);
    return under(r, realProj) && (!under(r, realFac) || under(realProj, realFac));
  };
  let written = 0, removed = 0;
  // Atomic: temp file + rename, so an interrupted run never leaves a half-written file.
  const put = (rel, buf) => {
    const dst = abs(rel);
    if (!inside(path.dirname(dst))) throw new Error(`${rel} resolves outside ${where}`);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    const tmp = `${dst}.factory-tmp-${process.pid}`;
    fs.writeFileSync(tmp, buf);
    try { fs.renameSync(tmp, dst); } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
    written++;
  };
  const self = selfCmd(global ? '--sync --global' : `--sync ${q(project)}`);
  const facPin = codegraphPin(factory);

  const owned = () => {
    const items = [];
    const old = readManifest(project, manifestRel) ?? { files: {} };
    const files = {};
    const plans = getPlan();
    // Pre-warm is explicit-sync only, so the manifest keeps the pin the last successful pre-warm recorded
    // (codegraph step below); hook mode warns every session until one runs, even after it updated opencode.json.
    const prewarmedPin = old.prewarmedPin;
    if (hook && facPin && old.prewarmedPin !== facPin) items.push({ level: 'warn', line: `CODEGRAPH_PIN ${old.prewarmedPin ?? 'none'} -> ${facPin}: run ${self}`, fix: self });
    for (const [rel, src] of Object.entries(plans)) {
      const dst = abs(rel), had = old.files[rel];
      const buf = renderOwned(rel, fs.readFileSync(src), global ? 'global' : 'project', project), want = sha256(buf);
      const st = lstat(dst);
      const keep = () => { if (had) files[rel] = had; };
      // Checked before the hash shortcut: a file reached through a symlinked dir (old global wiring) is not ours.
      if (!inside(path.dirname(dst))) { items.push({ level: 'fail', line: `ERROR ${rel}: resolves outside ${where} (symlinked dir? see --check)` }); keep(); continue; }
      if (st && !st.isFile()) { items.push({ level: 'fail', line: `MISSING ${rel} (not a file, left as is)`, fix: [`move ${q(dst)} out of the way`, self] }); keep(); continue; }
      const cur = st && sha256(fs.readFileSync(dst));
      if (cur === want) { files[rel] = want; continue; }
      // Global dir: a file never placed by us (their own opencode.json, agents) is the user's config, not drift.
      if (st && global && had === undefined) { items.push({ level: 'warn', line: `USER_FILE ${rel} (yours, skipped)` }); continue; }
      if (st && cur !== had) { items.push({ level: 'fail', line: `MODIFIED ${rel} (not overwritten)`, fix: [bakFix(dst), self] }); keep(); continue; }
      try { put(rel, buf); files[rel] = want; } catch (e) { items.push({ level: 'fail', line: `ERROR ${rel}: ${e.message}` }); keep(); }
    }
    // Orphans: owned before, no longer shipped. Remove only if unmodified; the manifest is project data, so
    // only paths under .opencode/ (global: under the dir) without '..' are ever touched.
    for (const [rel, had] of Object.entries(old.files)) {
      if (rel in plans) continue;
      if (!rel.startsWith(global ? '' : '.opencode/') || path.isAbsolute(rel) || /^[a-zA-Z]:/.test(rel) || rel.includes('\\') || rel.split('/').includes('..') || !inside(path.dirname(abs(rel)))) {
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
    const next = manifestText(factorySha(factory), prewarmedPin, files);
    let prev = null;
    try { prev = fs.readFileSync(abs(manifestRel), 'utf8'); } catch { /* first sync */ }
    if (prev !== next) put(manifestRel, next);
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

  // Step 6 (explicit only): owned keys in the committed settings, then per-clone registration. Never
  // `marketplace add --scope project`: it writes an absolute path into committed settings (BOOT-000).
  const claude = () => {
    const items = [];
    let rel = path.relative(realProj, realFac).split(path.sep).join('/');
    if (!rel.startsWith('../') && !isAbs(rel)) rel = `./${rel}`;
    const sp = abs('.claude/settings.json');
    let text = null, s = {};
    try { text = fs.readFileSync(sp, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    if (text !== null) {
      try { s = JSON.parse(text); } catch { s = null; }
      if (!s || typeof s !== 'object' || Array.isArray(s)) return [{ level: 'fail', line: 'INVALID_JSON .claude/settings.json (not touched, plugin not registered)', fix: [`fix the JSON in ${q(sp)}`, self] }];
    }
    const before = JSON.stringify(s);
    s.extraKnownMarketplaces = { ...s.extraKnownMarketplaces, [MARKETPLACE]: { source: { source: 'directory', path: rel } } };
    s.enabledPlugins = { ...s.enabledPlugins, [PLUGIN]: true };
    if (JSON.stringify(s) !== before) {
      // Keep the file's indent and line endings; other keys and their order are untouched.
      const indent = /\n([ \t]+)"/.exec(text ?? '')?.[1] ?? 2;
      const eol = text?.includes('\r\n') ? '\r\n' : '\n';
      put('.claude/settings.json', JSON.stringify(s, null, indent).replaceAll('\n', eol) + eol);
      items.push({ level: 'ok', line: `SETTINGS .claude/settings.json (${MARKETPLACE} marketplace at ${rel}, ${PLUGIN} enabled)` });
    }
    const claudeBin = which('claude');
    if (!claudeBin) {
      items.push({ level: 'warn', line: 'CLAUDE_MISSING claude not on PATH; plugin not registered for this clone', fix: ['install Claude Code: https://code.claude.com/docs/en/setup', self] });
      return items;
    }
    for (const args of [['plugin', 'marketplace', 'add', rel, '--scope', 'local'], ['plugin', 'install', PLUGIN, '--scope', 'project']]) {
      const r = exec(claudeBin, args, { cwd: project, timeout: 300000 });
      if (r.status !== 0) {
        items.push({ level: 'fail', line: `CLAUDE_FAILED claude ${args.join(' ')}: ${lastLine(r)}`, fix: [`cd ${q(project)}`, `claude ${args.map((a) => q(a)).join(' ')}`] });
        return items;
      }
      items.push({ level: 'ok', line: `OK claude ${args.join(' ')}` });
    }
    return items;
  };

  // Step 7 (explicit only): serial npx pre-warm so the first MCP start is warm, then `codegraph init` if the
  // project has no index. Failures warn: the rest of the factory works without codegraph.
  const codegraph = () => {
    if (!facPin) return [];
    const pkg = `@colbymchenry/codegraph@${facPin}`;
    const npx = which('npx');
    if (!npx) return [{ level: 'warn', line: `NPX_MISSING npx not on PATH; ${pkg} not pre-warmed`, fix: TOOL_FIX.node }];
    const r = exec(npx, ['-y', pkg, '--version'], { cwd: project, timeout: 300000 });
    if (r.status !== 0) return [{ level: 'warn', line: `CODEGRAPH_PREWARM_FAILED npx -y ${pkg} --version: ${lastLine(r)}`, fix: npxFix(facPin, self) }];
    const items = [{ level: 'ok', line: `OK codegraph ${facPin} pre-warmed` }];
    const m = readManifest(project);
    if (m && m.prewarmedPin !== facPin) put(MANIFEST, manifestText(m.factorySha, facPin, m.files));
    if (!lstat(abs('.codegraph'))) {
      const i = exec(npx, ['-y', pkg, 'init', '-y'], { cwd: project });
      items.push(i.status === 0
        ? { level: 'ok', line: 'CREATED .codegraph/ (codegraph init)' }
        : { level: 'warn', line: `CODEGRAPH_INIT_FAILED: ${lastLine(i)}`, fix: [`cd ${q(project)}`, `npx -y ${pkg} init -y`] });
    }
    return items;
  };

  const sections = global ? [['opencode global', owned]] : [['opencode', owned], ['user files', userFiles]];
  // ADR-0005 safeguard 4: hook mode never runs claude, npx or writes .claude/settings.json.
  if (!hook && !global) sections.push(['claude', claude], ['codegraph', codegraph]);
  const { failed, warned } = report(sections, notes);
  if (written || removed) notes?.unshift(`${written} written, ${removed} removed`);
  console.log(`sync: ${written} written, ${removed} removed, ${failed} failed, ${warned} warnings`);
  return failed ? 1 : 0;
}

// ---------------------------------------------------------------------------
// --install-tools (BOOT-006): pinned rtk-oss from the GitHub release into the user PATH. Explicit only.
// ---------------------------------------------------------------------------
// Windows user PATH via the registry, not setx (truncates at 1024 chars) nor
// [Environment]::SetEnvironmentVariable (rewrites REG_EXPAND_SZ as REG_SZ, breaking %VAR% entries).
// The dir comes in through the environment, so nothing is interpolated into the script.
const PS_ADD_PATH = `
$d = $env:FACTORY_RTK_DIR
$k = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true)
$p = [string]$k.GetValue('Path', '', 'DoNotExpandEnvironmentNames')
if (($p -split ';') -contains $d) { 'PRESENT'; exit 0 }
$k.SetValue('Path', ((@($p.TrimEnd(';'), $d) | Where-Object { $_ }) -join ';'), 'ExpandString')
[Environment]::SetEnvironmentVariable('FACTORY_INIT_BROADCAST', $null, 'User')
'ADDED'
`;

// base: release download URL; tests point it at a local server. The asset must still match tools.lock.json.
export async function installTools({ factory = FACTORY_ROOT, platform = process.platform, arch = process.arch, home = os.homedir(), env = process.env, base, force = false } = {}) {
  const pin = JSON.parse(fs.readFileSync(path.join(factory, 'tools.lock.json'), 'utf8')).tools?.rtk;
  const key = `${platform}-${arch}`, asset = pin?.assets?.[key];
  if (!asset) {
    console.error(`factory-init: UNSUPPORTED rtk-oss ${pin?.version ?? '?'} has no build for ${key} (available: ${Object.keys(pin?.assets ?? {}).join(', ') || 'none'}); nothing installed`);
    return 1;
  }
  if (!/^\d+\.\d+\.\d+$/.test(pin.version) || !/^[\w.-]+$/.test(asset.file) || !/^[0-9a-f]{64}$/.test(asset.sha256)) {
    console.error(`factory-init: invalid rtk entry in tools.lock.json (${key}); nothing installed`); return 1;
  }
  const win = platform === 'win32', exe = win ? 'rtk.exe' : 'rtk';
  const dir = win ? path.join(env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local'), 'Programs', 'rtk') : path.join(home, '.local', 'bin');
  const dest = path.join(dir, exe);
  const isPin = (bin) => { const v = parseVersion(toolVersion(bin)); return !!v && cmpVersion(v, parseVersion(pin.version)) === 0; };

  if (isPin(dest)) console.log(`OK rtk ${pin.version} already installed at ${dest}`);
  else {
    // Never silently replace a user's own rtk (another edition/version, or an unrelated tool named rtk).
    if (!force && fs.lstatSync(dest, { throwIfNoEntry: false })) {
      console.error(`factory-init: ${dest} exists and is not rtk-oss ${pin.version} (its --version: ${toolVersion(dest) ?? 'no output'}); nothing installed\n  fix: ${selfCmd('--install-tools --force')} to replace it, or move it away`);
      return 1;
    }
    base ??= `https://github.com/rtk-ai/rtk/releases/download/v${pin.version}`;
    const get = async (name) => {
      const url = `${base}/${name}`;
      const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(180000) });
      if (!res.ok) throw new Error(`GET ${url}: HTTP ${res.status}`);
      // No https -> http downgrade on redirect.
      if (new URL(base).protocol === 'https:' && new URL(res.url).protocol !== 'https:') throw new Error(`GET ${url}: redirected to non-HTTPS ${res.url}`);
      return Buffer.from(await res.arrayBuffer());
    };
    let buf, sums;
    try { [buf, sums] = await Promise.all([get(asset.file), get('checksums.txt')]); } catch (e) {
      console.error(`factory-init: download failed: ${e.message}; nothing installed`); return 1;
    }
    const got = sha256(buf);
    const upstream = sums.toString('utf8').split(/\r?\n/)
      .map((l) => /^([0-9a-fA-F]{64})\s+\*?(\S+)$/.exec(l.trim()))
      .find((m) => m && path.posix.basename(m[2]) === asset.file)?.[1].toLowerCase();
    if (got !== asset.sha256 || got !== upstream) {
      console.error(`factory-init: CHECKSUM_MISMATCH ${asset.file}: downloaded ${got}, tools.lock.json ${asset.sha256}, checksums.txt ${upstream ?? 'no entry'}; nothing installed`);
      return 1;
    }
    console.log(`OK ${asset.file} sha256 ${got} (matches tools.lock.json and checksums.txt)`);
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-rtk-'));
    try {
      const arc = path.join(tmp, asset.file), out = path.join(tmp, 'x');
      fs.writeFileSync(arc, buf);
      fs.mkdirSync(out);
      // No shell. Windows 10 1803+ ships bsdtar as System32\tar.exe, which reads zip; the full path keeps Git
      // Bash's GNU tar (no zip support, C: parsed as a remote host) from winning. No PowerShell policy issues.
      const tar = win ? path.join(env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
      const x = spawnSync(tar, [win ? '-xf' : '-xzf', arc, '-C', out], { encoding: 'utf8', timeout: 120000 });
      if (x.status !== 0) throw new Error(`extract failed: ${lastLine(x)}`);
      const found = [];
      walk(out, '', true, found);
      const bins = found.filter(([, p]) => path.basename(p) === exe);
      if (bins.length !== 1) throw new Error(`expected one ${exe} in ${asset.file}, found ${bins.length}`);
      const bin = bins[0][1];
      if (!win) fs.chmodSync(bin, 0o755);
      if (!isPin(bin)) throw new Error(`extracted ${exe} does not report version ${pin.version}`);
      // Atomic place: copy next to the target, then rename over it.
      fs.mkdirSync(dir, { recursive: true });
      const t = `${dest}.factory-tmp-${process.pid}`;
      fs.copyFileSync(bin, t);
      if (!win) fs.chmodSync(t, 0o755);
      try { fs.renameSync(t, dest); } catch (e) { fs.rmSync(t, { force: true }); throw e; }
    } catch (e) {
      console.error(`factory-init: ${e.message}; rtk not installed`); return 1;
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
    console.log(`INSTALLED rtk-oss ${pin.version} -> ${dest}`);
  }

  if (win) {
    const ps = path.join(env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const r = spawnSync(ps, ['-NoProfile', '-NonInteractive', '-Command', PS_ADD_PATH], { encoding: 'utf8', timeout: 60000, env: { ...env, FACTORY_RTK_DIR: dir } });
    if (r.status !== 0) { console.error(`factory-init: could not add ${dir} to the user PATH: ${lastLine(r)}\n  fix: add ${dir} to Path in "Edit environment variables for your account"`); return 1; }
    if (r.stdout.includes('ADDED')) console.log(`PATH added ${dir} to the user PATH; open a new terminal`);
  } else if (!(env.PATH ?? '').split(':').includes(dir)) {
    console.log(`NOTE ${dir} is not on PATH; add to your shell profile: export PATH="$HOME/.local/bin:$PATH"`);
  }
  const first = which('rtk', env, platform);
  if (first && path.resolve(first) !== path.resolve(dest)) console.log(`WARN another rtk comes first on PATH: ${first} (rtk-oss pin is ${dest})`);
  return 0;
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
  // --install-tools is async (fetch); the other modes return a number.
  Promise.resolve(main(process.argv.slice(2))).then((code) => { process.exitCode = code; });
}
