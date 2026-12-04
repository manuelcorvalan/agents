// factory-sync OpenCode plugin (BOOT-013, ADR-0005 Decision 6)
// `factory-init --sync` copies this file into <project>/.opencode/plugins/.
// At load it runs `node <project>/.factory/bin/factory-init.mjs --sync --hook <project>`
// so agents synced here are seen in the same OpenCode start.
//
// One file for both runtimes, same shape as graphify.js: OpenCode 2 reads `id`
// and `setup()`, OpenCode 1 reads `server()`. Nothing is imported from an
// opencode package.
//
// Never blocks startup: no throw, no stdout, at most one stderr line.
// FACTORY_NO_AUTOSYNC=1 is handled by factory-init itself (env is passed through).
import { spawnSync } from "child_process";
import { existsSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";

// A project and a directory above it (often ~) can each hold a copy of this
// file. OpenCode 2 fails the second plugin with the same id ("Duplicate plugin
// ID"), so the id carries this file's location (same hash as graphify.js).
const location = [...import.meta.url].reduce((hash, ch) => (Math.imul(hash, 31) + ch.charCodeAt(0)) >>> 0, 7);

// <project>/.opencode/plugins/factory-sync.js -> <project>
const project = dirname(dirname(dirname(fileURLToPath(import.meta.url))));

// Not exported: OpenCode 1 calls every exported function as a plugin.
function runSync(dir = project, log = (l) => process.stderr.write(l + "\n")) {
  try {
    const script = join(dir, ".factory", "bin", "factory-init.mjs");
    if (!existsSync(script)) return null; // not a factory project: stay silent
    // "node", not process.execPath: inside OpenCode that is the Bun/OpenCode binary.
    const r = spawnSync("node", [script, "--sync", "--hook", dir], {
      cwd: dir,
      env: process.env,
      encoding: "utf8",
      stdio: ["ignore", "ignore", "pipe"],
      timeout: 5000,
      windowsHide: true,
    });
    const line = r.error ? `factory-sync: ${r.error.code || r.error.message}` : (r.stderr || "").split(/\r?\n/).find(Boolean);
    if (line) log(line.slice(0, 300));
    return r;
  } catch (e) {
    try { log(`factory-sync: ${e?.message ?? e}`); } catch {}
    return null;
  }
}

// Once per OpenCode server start (module load), before agent discovery.
const ran = (globalThis.__factorySyncRan ??= new Set());
if (!ran.has(project)) {
  ran.add(project);
  runSync();
}

export default {
  id: `factory-sync-${location.toString(16)}`,
  async setup() {},
  async server() {
    return {};
  },
};
