#!/usr/bin/env node
// agents-verify — check the multi-layer agent definitions stay in sync.
// Exit 0 = ok, 1 = drift. Usage: node bin/agents-verify.mjs [--self-test]
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CANONICAL = join(ROOT, "agents");
const CLAUDE = join(ROOT, ".claude", "agents");
const BUNDLE = join(ROOT, "claude", "agents");
const OPENCODE = join(ROOT, "opencode.json");
// config surfaces that must carry no "jira" after the GitHub Projects migration
const CONFIG = ["opencode.json", ".claude/settings.json", ".mcp.json", ".env.example"];
// roles with no Claude Code wrapper (pm is the orchestrator, not a subagent)
const NO_WRAPPER = new Set(["pm"]);

const read = (p) => readFileSync(p, "utf8");
const roles = () =>
  readdirSync(CANONICAL)
    .filter((f) => f.endsWith(".md"))
    .map((f) => f.slice(0, -3))
    .sort();
const perms = () => JSON.parse(read(OPENCODE)).agent ?? {};
const hasCodegraph = (role) => perms()[role]?.permission?.["codegraph_*"] === "allow";
const wrapperTools = (p) => {
  if (!existsSync(p)) return null;
  const line = read(p).split("\n").find((l) => l.startsWith("tools:"));
  return line ? line.slice("tools:".length).trim() : "";
};

export function verify() {
  const f = [];
  // 1. wrapper existence (both layers) for every canonical role
  for (const role of roles()) {
    if (NO_WRAPPER.has(role)) continue;
    for (const [layer, dir] of [["claude", CLAUDE], ["bundle", BUNDLE]]) {
      if (!existsSync(join(dir, role + ".md"))) f.push(`MISSING wrapper ${layer}/agents/${role}.md`);
    }
  }
  // 2. no Jira remnants in config + wrappers
  for (const rel of CONFIG) {
    const p = join(ROOT, rel);
    if (existsSync(p) && /(JIRA_[A-Z_]+|jira_[a-z_]+|"jira"|mcp__jira__)/i.test(read(p))) f.push(`JIRA remnant in ${rel}`);
  }
  for (const role of roles()) {
    if (NO_WRAPPER.has(role)) continue;
    for (const dir of [CLAUDE, BUNDLE]) {
      const t = wrapperTools(join(dir, role + ".md"));
      if (t === null) continue;
      if (/jira|mcp__jira__/i.test(t)) f.push(`JIRA remnant in wrapper ${role}.md`);
      // 3. codegraph invariant: wrapper grants it iff opencode allows it
      if (t.includes("mcp__codegraph__codegraph_explore") !== hasCodegraph(role)) {
        f.push(`CODEGRAPH drift ${role}.md`);
      }
    }
  }
  return f;
}

if (process.argv.includes("--self-test")) {
  let ok = true;
  const n = Object.keys(perms()).length;
  if (hasCodegraph("backend")) console.log(`PASS codegraph mapping (backend=allow)`);
  else {
    console.log("FAIL codegraph mapping: backend should allow codegraph_*");
    ok = false;
  }
  console.log(`PASS parse opencode.json (${n} blocks)`);
  process.exit(ok ? 0 : 1);
}

const f = verify();
f.forEach((x) => console.log(x));
if (f.length) {
  console.log(`agents-verify: ${f.length} drift`);
  process.exit(1);
}
console.log(`agents-verify: OK (${roles().length} roles)`);
