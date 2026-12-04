# ADR-0005: Auto-bootstrap the factory when a project includes it

- **Status:** accepted 2026-12-04 (spike BOOT-000 done; Architect signed
  **GO with conditions**; C1-C3 closed, C2/C3 by the BOOT-018 CI matrix,
  see Go/No-Go)
- **Date:** 2026-12-04 (rev. 3, same day: spike design changes folded in)
- **Deciders:** Architect, user (decisions 1-4 below). Pending: PM, DevOps, Security
- **Related:** `bin/factory-init`, `bin/skills-verify`, `agents/skills-lock.json`, `.claude/`, `opencode.json`, `.opencode/`, `.envrc`, [ADR-0004](0004-no-build-step.md)

## Context

Goal: agents and their plugins initialize automatically when this repo is
included in a project, on both OpenCode and Claude Code, on Linux, macOS
**and Windows**.

Today the wiring is manual and partly global:

- `bin/factory-init <project>` (bash) symlinks `agents/` and `commands/` into
  `~/.config/opencode/` (**global**), copies `.env.example` -> `.env` and
  `templates/` (only if missing), runs `codegraph init`, and only *prints*
  instructions for Claude Code and graphify.
- Claude Code needs a manual `ln -s <factory>/.claude <project>/.claude`.
- Tools live at three levels: per-factory (agents, commands, graphify
  plugin+skills, MCP config for jira/context7/repomix/mermaid/excalidraw),
  per-user plugins (caveman, ponytail, opencode-claude-code-plugin), and
  per-machine binaries and global wiring (`rtk init -g`, `codegraph install`,
  node/npx, direnv).

Problems found while reviewing:

1. **Global OpenCode symlink.** Every project on the machine sees the same
   factory checkout. Two projects cannot pin different factory versions, and
   running `factory-init` for project B silently re-points project A.
2. **Broken relative paths in Claude Code wrappers.** `.claude/agents/*.md`
   say "Read `agents/<role>.md`". That path resolves against the *project*
   cwd, so it fails when `.claude/` is symlinked into a project that has no
   `agents/` dir.
3. **Schema drift (separate fix, but blocks this one).** OpenCode docs use
   `plugins` (plural) and the user's global config uses `mcp.servers.<name>`
   with `disabled`. The repo `opencode.json` uses `mcp.<name>` with `enabled`,
   and README uses `plugin`. Spike BOOT-000: OpenCode 2.4.4 still accepts the
   legacy shape and normalizes it (`mcp.<n>{enabled}` to
   `mcp.servers.<n>{disabled}`, `plugin` to `plugins`). The fix stays a
   cleanup, not a blocker.
4. **Symlinks are not portable.** On Windows, POSIX symlinks need admin or
   Developer Mode, and with `core.symlinks=false` git checks them out as
   plain text files holding the target path. The current repo tracks no
   symlinks (checked: `git ls-files -s` has no mode `120000`); this design
   must keep it that way and must not create symlinks in projects.

### User decisions (2026-12-04)

| # | Question | Decision |
|---|----------|----------|
| 1 | Include mechanism | Git submodule at `<project>/.factory`. **Accepted.** |
| 2 | Automatic trigger | direnv + Claude Code folder-trust prompt count as "automatic". **Accepted.** |
| 3 | Windows | **Required.** |
| 4 | caveman, ponytail, codegraph, rtk | **Must be part of the factory plugin**, not per-user/global wiring. |
| 5 | rtk binary placement | **User PATH** (`~/.local/bin` / `%LOCALAPPDATA%\Programs\rtk`), pinned and version-checked per project. No per-project launcher. |
| 6 | rtk build | **`rtk-oss`** (Apache-2.0 only), to avoid BUSL-1.1 on team machines. **Re-confirmed 2026-12-04 after BOOT-000**, accepting the gap (no `Read`/`Grep`/`Glob` compression, no `bulk-read`/`code-write`). No full-build option. Security confirms the license. |
| 7 | ponytail ledger | **Keep enabled** (upstream default: CSV under `~/.config/ponytail/`). |
| 8 | Namespaced agent names | Claude side only (`claude/pm-context.md`, `pm` skill, root `CLAUDE.md`). `agents/pm.md` unchanged (OpenCode has no namespace). |
| 9 | Spike timebox | **2 days** (BOOT-000). Items not reached are marked UNPROVEN and their stories stay conditional. |

### Platform facts used (verified 2026-12-04)

Claude Code (code.claude.com/docs/en/plugins-reference, /plugins/dependencies,
/plugins/install, /plugins/loading, /plugin-marketplaces,
/plugins/marketplace-reference, /hooks, /setup; local CLI 2.1.336):

- A plugin (`.claude-plugin/plugin.json`) can bundle `agents/`, `commands/`,
  `skills/`, hooks and `.mcp.json`. Custom component paths start with `./`.
  Plugin agents are namespaced `<plugin>:<agent>`.
- `${CLAUDE_PLUGIN_ROOT}` expands in hook commands, MCP command/args/env and
  in agent/skill/command Markdown bodies. `${CLAUDE_PROJECT_DIR}` and
  `${CLAUDE_PLUGIN_DATA}` also exist. A plugin-root `CLAUDE.md` is **not**
  loaded.
- **Plugin dependencies:** `plugin.json` `dependencies` (array of `"name"`,
  `"name@marketplace"` or `{name, marketplace, version}`). Installing a plugin
  installs and enables its dependencies **at the same scope**. Bare names
  resolve in the declaring plugin's own marketplace. Cross-marketplace
  dependencies need `allowCrossMarketplaceDependenciesOn` in the root
  `marketplace.json`.
- **Re-export:** a `marketplace.json` entry may point at another repo:
  `{"source": "github", "repo": "owner/repo", "ref": "...", "sha": "<40 hex>"}`.
- **Local-path marketplace:** relative plugin sources resolve from the
  marketplace root (the dir holding `.claude-plugin/`). Plugins from a
  local-path marketplace are **loaded in place, not copied** to the cache;
  `CLAUDE_PLUGIN_ROOT` points at the source dir. Git marketplaces are copied
  to `cache/<marketplace>/<plugin>/<version>/`.
- **Symlinks inside plugins:** links whose target is inside the plugin dir are
  kept; targets outside are skipped or dereferenced. (We use none.)
- **Project `enabledPlugins` alone does not install.** Marketplaces from
  `extraKnownMarketplaces` are cloned after the trust dialog, but each clone
  must run `claude plugin install <p>@<m> --scope project`. Whether Claude
  prompts to install on trust: UNPROVEN (BOOT-000: needs the interactive
  trust dialog and a login; CI cannot drive it). Spike facts: the CLI does
  not see a marketplace declared only in committed project settings before
  trust (`install` fails "not found in marketplace"), and
  `marketplace add ./.factory --scope project` writes an **absolute** path
  into the committed `.claude/settings.json`. `--scope local` writes the
  absolute path to git-ignored `settings.local.json` and leaves a committed
  relative `"./.factory"` untouched. `-p` does not count as trust.
- `plugin.json` `agents` must be a `.md` file or an array of them (a
  directory string fails validation). When `agents` is set, the default
  `agents/` folder is ignored, so the factory's canonical OpenCode
  `agents/*.md` are not loaded as Claude agents (BOOT-000).
- **Hooks on Windows:** `type: command` shell-form hooks run in Git Bash if
  installed, else PowerShell. Hooks accept `shell: "bash" | "powershell"`, and
  an exec form (`args`) that bypasses the shell. Git for Windows is
  recommended, not required, by Claude Code itself.
- **SessionStart:** matchers `startup|resume|clear|compact|fork`.
  `additionalContext` is capped at **10,000 characters**; above that Claude
  gets a file path plus a 2,000-char preview. SessionStart under `claude -p`:
  **fires** (BOOT-000, Linux/macOS/Windows), even before login, and its
  `additionalContext` reaches the model request.
- No install-time plugin hook. `Setup` runs only with `--init`,
  `--init-only` or `--maintenance`. Plugin `bin/` is on the Bash tool PATH
  but **not** on the hook PATH (BOOT-000, Linux: `command -v` from a
  SessionStart hook finds nothing); hooks must call scripts by
  `${CLAUDE_PLUGIN_ROOT}/...` path.
- On Windows, Claude finds Git Bash at its standard install path even when
  Git is off `PATH` and when `CLAUDE_CODE_GIT_BASH_PATH` points at a missing
  file; shell-form hooks then still run in Git Bash. Exec-form hooks
  (`command` + `args`) start `node` directly, without a shell (BOOT-000).

OpenCode (opencode.ai/docs/config, /plugins, /agents):

- Configs are merged: global, then project files from farthest ancestor to
  nearest. Project config may be `opencode.json` or `.opencode/opencode.json`;
  both are merged in the order global, `opencode.json`,
  `.opencode/opencode.json`, `.opencode/`, and **`.opencode/opencode.json`
  wins** on conflicts (BOOT-000, OpenCode 2.4.4, all three OSes).
- `.opencode/agents/*.md`, `.opencode/commands/*.md`,
  `.opencode/skills/<n>/SKILL.md`, `.opencode/plugins/*.{js,ts}` are
  discovered. `.claude/skills` is also read.
- `plugins` accepts npm names (installed in background at startup; ranges and
  `latest` auto-update every 24 h), local dirs and `file://` URLs.
- `{env:VAR}` and `{file:path}` substitution works in JSON strings, relative
  to the config file dir.
- BOOT-000 results (OpenCode 2.4.4, Bun runtime):
  - A `.opencode/plugins/*.js` module is evaluated at load, before agent
    discovery: files it writes into `.opencode/agents/` are listed in the
    **same** start. A 2.x plugin must `export default { id, setup }` (or
    `effect`); other shapes log `PluginModule.LoadError`, but module side
    effects have already run.
  - `OPENCODE_CONFIG_DIR` exists. It **replaces** the global config dir (it
    is not added to it) and is env-only.
  - Native Windows (pwsh and Git Bash): OpenCode runs, merges the project
    configs, loads `.opencode/plugins`, lists `.opencode/agents` copies and
    spawns `node` MCP servers.
  - Plugin APIs that register agents/commands/MCP at runtime, and a
    session-start event: UNPROVEN (not tested; the copy design does not
    need them). caveman's upstream 2.x plugin uses `session.created`.
  - Symlink behavior: not applicable (the design uses none).

Tools (upstream READMEs/LICENSEs; local installs inspected):

| Tool | Upstream | License | Install paths documented |
|------|----------|---------|--------------------------|
| caveman 4.1.0 local; pinned sha `41d4d9afb04a` = 5.1.0 | `JuliusBrussee/caveman` (Claude marketplace `caveman`) | Apache-2.0 (+ MIT for pre-3.0 parts) | Claude plugin; OpenCode via `npx -y github:JuliusBrussee/caveman -- --only opencode`; `install.ps1` |
| ponytail 5.3.3 | `DietrichGebert/ponytail` (Claude marketplace `ponytail`) | MIT | Claude plugin; OpenCode npm `@dietrichgebert/ponytail` |
| codegraph 1.6.7 | `colbymchenry/codegraph`, npm `@colbymchenry/codegraph` | MIT | npm/npx; `install.sh`; Windows `install.ps1`; release SHA256SUMS |
| rtk 1.2.0 (1.3.0 latest) | `rtk-ai/rtk` | CLI Apache-2.0, **bundled engine BUSL-1.1**; `rtk-oss` variant Apache-2.0 only | `brew`, `winget install rtk-ai.rtk`, `install.sh`; release `checksums.txt` |

caveman and ponytail hooks are Node scripts (`node .../caveman-activate.js`);
caveman's hook commands are POSIX shell (`command -v`, `sed`), so they need
Git Bash on Windows. rtk's Claude hook is `rtk hook claude` (PreToolUse);
its OpenCode plugin is a thin `rtk.ts` shim calling `rtk hook opencode`.
direnv: upstream lists Unix-like OS as prerequisite; a PowerShell hook
(`direnv hook pwsh`) is documented, cmd is not; Windows builds are third-party.

## Decision

Ship the factory as **one git submodule per project, pinned by SHA**, wired by
**one idempotent Node script**, and use each platform's native discovery on
top of it. No symlinks anywhere.

1. **Include mechanism: git submodule at `<project>/.factory`.** The submodule
   SHA is the single version pin for both platforms and for every bundled
   third-party tool (their pins live in files inside the submodule).
2. **Claude Code: the factory repo is a Claude Code plugin and a local-path
   marketplace.** Explicit `--sync` writes the committed project
   `.claude/settings.json` itself (owned keys only:
   `extraKnownMarketplaces.opencode-agents` with relative `"path": "./.factory"`
   and `enabledPlugins`), then per clone runs
   `claude plugin marketplace add ./.factory --scope local` (absolute path goes
   to git-ignored `settings.local.json`) and
   `claude plugin install opencode-agents@opencode-agents --scope project`.
   Never `marketplace add --scope project`: it writes an absolute path into
   committed settings (BOOT-000). caveman and ponytail come in as **plugin
   dependencies** re-exported by the factory marketplace (see Bundling).
3. **OpenCode: per-project generated copies, not symlinks.** `--sync` copies
   the factory's OpenCode files into the project's `.opencode/` and records
   each written file in `.opencode/.factory-manifest.json` (path -> sha256 +
   factory SHA). One code path on every OS. No writes to `~/.config/opencode/`
   by default.
4. **Runtime: Node.js (>= 22 LTS), stdlib only.** `bin/factory-init.mjs` is
   the single implementation. `bin/factory-init` (sh) and
   `bin/factory-init.cmd` are 1-line launchers (`node "<dir>/factory-init.mjs" %*`).
5. **`--sync` stays the only writer, and may now be invoked by a hook** under
   the safeguards below. `--check` is read-only and exits non-zero on drift.
6. **Triggers:**
   - Claude Code (all OSes): plugin SessionStart hook runs `--sync --hook`.
   - OpenCode on Linux/macOS: direnv `.envrc` runs `--sync --hook` on `cd`.
   - OpenCode on Windows (and as a direnv-free fallback anywhere): the
     factory's OpenCode plugin `.opencode/plugins/factory-sync.js` runs
     `--sync --hook` at module load (`export default { id: "factory-sync",
     setup }`, `spawnSync("node", ...)`: `process.execPath` is the OpenCode/Bun
     binary). Synced `.opencode/agents/` apply in the **same** start
     (BOOT-000). Changes to `.opencode/opencode.json`, plugins, commands and
     skills are assumed to apply on the next start (not proven either way).
   - CI: `--check`.
7. **Windows prerequisite: Git for Windows.** It is needed for submodules
   anyway, and caveman's shell-form hooks require Git Bash. The factory's own
   hooks are exec form (`node <script>`), so they need no shell on any OS. `core.symlinks` does not matter because neither the
   factory nor the generated project files contain symlinks.

### Why Node (one cross-platform runtime)

| Option | For | Against |
|--------|-----|---------|
| **Node .mjs** (chosen) | Already a hard dependency: npx MCP servers, caveman and ponytail hooks, codegraph. Same behavior on all OSes. Stdlib has `fs`, `crypto`, `child_process`, `https`. Plain `.mjs`, no `package.json`, no build: ADR-0004 holds. | Script must avoid POSIX-only calls. |
| Python | Already used by `bin/skills-verify`. | Not otherwise required; on Windows `python` often resolves to the Microsoft Store stub. Adds a second runtime. |
| bash (Git Bash) | Current script. | Not available to OpenCode on Windows outside Git Bash; path translation pitfalls (`/c/` vs `C:\`). |
| PowerShell + bash | Native on Windows. | Two implementations to keep in sync. |

`bin/skills-verify` is ported to Node (folded into `factory-init --check`) so
Windows needs only Node + Git. The Python file stays until the port lands.

### Why copies, not junctions or symlinks (OpenCode wiring)

- POSIX symlinks: need admin/Developer Mode on Windows; rejected.
- Directory junctions: no admin needed, but directories only (not
  `opencode.json` or single plugin files), and a Windows-only code path.
  Rejected.
- `{file:...}` in a generated `opencode.json` `agent` block: avoids copying
  agent bodies, but still generates config and moves agent frontmatter into
  JSON. Kept as a spike alternative, not chosen.
- **Manifest-owned copies (chosen):** identical on all OSes. Cost: a stale
  copy between a submodule update and the next sync; `--check` detects it and
  every trigger re-syncs. Generated paths are added to the project
  `.gitignore` by `--sync` (append-only, once).

### `--sync` safeguards (why a hook may call it)

The old rule was "only an explicit human `--sync` writes". It is revised to
"only `--sync` writes, and `--sync --hook` writes only what it owns":

1. **Consent gate first.** The hook only exists after workspace trust plus an
   explicit project-scope plugin install (Claude), `direnv allow` (direnv), or
   the first manual `--sync` that copies `factory-sync.js` (OpenCode).
2. **Owned paths only.** Hook mode writes only files listed in the manifest,
   and only when their on-disk hash still equals the manifest hash. A file the
   user edited is left alone and reported as `MODIFIED`.
3. **Create-only for user files.** `.env`, `templates/`, `.envrc`,
   `.gitignore` lines: created or appended only if missing; never rewritten.
4. **No network, no binaries, no `claude plugin install`, no npx pre-warm and
   no write to `.claude/settings.json` in hook mode.** Those run only from an
   explicit `factory-init --sync` or `factory-init --install-tools`. Hook mode
   that sees a changed codegraph pin (manifest vs submodule) reports "run
   `factory-init --sync`" instead of letting the next MCP start install cold.
5. **Fast no-op.** If manifest `factorySha` equals the submodule HEAD and all
   hashes match, exit 0 in well under 1 s without writing.
6. **Opt-out:** `FACTORY_NO_AUTOSYNC=1` turns hook mode into `--check`.
7. **Never fails the session.** Hook mode always exits 0; problems go to
   stderr / `additionalContext` (Claude) as a short report.

### What `--sync <project>` does (each step skips when already correct)

| # | Action | Hook mode |
|---|--------|-----------|
| 1 | Copy `.factory/agents/*`, `.factory/commands/*`, `.factory/.opencode/skills/*`, `.factory/.opencode/plugins/*` (graphify, caveman, rtk shim, factory-sync) into `.opencode/`; write `.opencode/opencode.json` from `.factory/opencode.json`; update manifest | yes (owned paths only) |
| 2 | `.env` from `.factory/.env.example` if missing; warn if not git-ignored | yes (create-only) |
| 3 | `templates/` if missing | yes (create-only) |
| 4 | `.envrc` from `.factory/templates/envrc` if missing (POSIX only) | yes (create-only) |
| 5 | Append generated paths to `.gitignore` if missing | yes (append-only) |
| 6 | Merge owned keys into committed `.claude/settings.json` (relative `./.factory` marketplace + `enabledPlugins`; other keys untouched), then `claude plugin marketplace add ./.factory --scope local` and `claude plugin install opencode-agents@opencode-agents --scope project` (pulls caveman + ponytail as dependencies). Skipped with a hint if `claude` is not on PATH | **no** |
| 7 | Pre-warm codegraph serially: `npx -y @colbymchenry/codegraph@<pin> --version` (`shell: true` on Windows; raw `spawn('npx')` is `ENOENT` there); then `... init` if `.codegraph/` is missing | **no** (prints hint) |
| 8 | Skill/vendor hash verification (ported `skills-verify`) | yes (report only) |

`--check`: same probes, no writes, plus tool presence/version (`node`, `git`,
`rtk`), an absolute marketplace path in committed `.claude/settings.json`,
`plugin.json` `agents` list vs `claude/agents/*.md`, a codegraph MCP
`initialize` probe (on `not found`: print the fix, clear the `_npx` entry and
re-run `--sync`), duplicate global wiring (`~/.config/opencode/agents`, global
`rtk init -g` hook, user-scope caveman/ponytail, global codegraph MCP), and
the exact install command for anything missing.

`--install-tools`: explicit, interactive-safe installer for pinned binaries
(rtk, and the codegraph fallback if condition C2 triggers it; see Bundling).
Never called by a hook.

`--global`: keeps today's `~/.config/opencode` behavior as explicit opt-in
(implemented with copies, not symlinks).

### Bundling: how each tool is "part of the factory plugin"

Pins live in the submodule: Claude side in `.claude-plugin/marketplace.json`
(`sha`), OpenCode side in `opencode.json` (exact npm versions) and
`agents/skills-lock.json` (vendored file hashes), binaries in
`tools.lock.json` (version + per-OS sha256).

| Tool | Claude Code | OpenCode | Per-OS notes |
|------|-------------|----------|--------------|
| **caveman** | Factory `marketplace.json` re-exports `caveman` (`github JuliusBrussee/caveman`, pinned `sha`). `opencode-agents` `plugin.json` declares `"dependencies": ["caveman"]`; installed at project scope with the factory plugin. Not vendored. | Vendor from the **same sha** as the Claude entry: `src/plugins/opencode/` (`plugin.js`, `server.js`, `package.json`, `commands/`) + `src/hooks/caveman-config.js` and `caveman-parse.js` as `.cjs` into `.factory/.opencode/plugins/caveman/`, caveman skills into `.opencode/skills/`, upstream `LICENSE` + `NOTICE` (Apache-2.0 §4), hashes in `skills-lock.json`. Copied by `--sync`. **Not** also listed in `plugins` (loads twice). Always-on rules ship in the project via `opencode.json` `instructions` (`.opencode/plugins/caveman/rules/caveman-activate.md`; chosen over an `AGENTS.md` block; `--sync --global` rewrites it to an absolute path), not in `~/.config/opencode/AGENTS.md`. | Hooks run `node`; shell form uses `command -v`/`sed`, so Windows needs Git Bash (prerequisite); BOOT-000 proved they run under Git Bash on Windows. Accepted exception: the OpenCode plugin writes a mode flag file (state only, no code) to the user-level OpenCode config dir; documented in README. Pinned sha resolves to caveman 5.1.0 (pnpm-lockfile warning, hooks run); Release Manager confirms the pin deliberately. |
| **ponytail** | Same pattern: re-exported entry (`github DietrichGebert/ponytail`, pinned `sha`), `"dependencies": ["ponytail"]`. Not vendored. | `"plugins": ["@dietrichgebert/ponytail@5.3.3"]` in factory `opencode.json` (exact version: no 24 h auto-update). | Hooks need `node`. Its `userConfig` (webhook, ledger) prompts per user at install; defaults keep data local. |
| **codegraph** | `.mcp.json` server `codegraph`: `npx -y @colbymchenry/codegraph@<pin> serve --mcp`. No separate binary install. | Same command under `mcp.servers.codegraph` in factory `opencode.json`. | Claude Code on native Windows runs plain `npx` (no `cmd /c`; BOOT-000). Cold npx start (21.6-28.8 s, once 36.5 s outside Claude) races the 30 s MCP timeout, and a broken `_npx` entry makes every later start fail fast until cleared. So: one MCP entry per package, explicit `--sync` pre-warms serially, `--check` probes `initialize`. Fallback (condition C2): pinned `npm i -g @colbymchenry/codegraph@<pin>` under `--install-tools`, MCP command `codegraph serve --mcp`. npx under OpenCode on Windows: proven by BOOT-018 CI (condition C3 closed). MIT, but we only reference it; integrity is npm registry integrity, not a factory-held hash. |
| **rtk** | Plugin hook `PreToolUse`, exec form: `{"command": "node", "args": ["${CLAUDE_PLUGIN_ROOT}/claude/hooks/rtk-hook.mjs"]}`. The script finds `rtk` on `PATH` (`PATHEXT` on Windows), pipes stdin to `rtk hook claude`, exits 0 with no output if rtk is missing (the POSIX shell guard is invalid under PowerShell, BOOT-000). Matcher `Bash` only (rtk-oss, decision 6). Replaces the user-global `rtk init -g` hook. | Vendor upstream `rtk.ts` shim (Apache-2.0, notice kept) into `.factory/.opencode/plugins/rtk.ts`; copied by `--sync`. Replaces `rtk init -g --opencode`. | **Binary is not redistributed** (full build bundles BUSL-1.1 engine). Build: `rtk-oss` (decision 6, re-confirmed; lacks `Read`/`Grep`/`Glob` compression and `bulk-read`/`code-write`). `--install-tools` downloads the pinned `rtk-oss` build from `github.com/rtk-ai/rtk`, checks sha256 against both upstream `checksums.txt` and `tools.lock.json`, installs to `~/.local/bin` (Linux/macOS) or `%LOCALAPPDATA%\Programs\rtk` + user PATH (Windows). Windows release asset: **exists** (`rtk-oss-x86_64-pc-windows-msvc.zip`, v1.3.0, sha256 matches `checksums.txt`; no Windows arm64 build). winget has only `rtk-ai.rtk` (full BUSL build; pinned `--version` works), **no `rtk-oss` package**: no winget fallback. Unsupported targets (Windows arm64 for rtk-oss) are reported, never silently substituted. Missing rtk degrades to no rewriting, never an error. |

Binaries (node, git, rtk) stay per machine: a plugin cannot ship them without
redistribution, and all hooks call them via PATH. What is per project is the
**wiring** (hooks, MCP entries, OpenCode plugins) and the **pinned version**,
which `--check` enforces.

### Claude Code plugin layout (in the factory repo)

```
.claude-plugin/plugin.json        name "opencode-agents", version = release semver,
                                  dependencies ["caveman", "ponytail"],
                                  agents ["./claude/agents/pm.md", ...] (explicit array:
                                    a directory fails validation; it also keeps the
                                    canonical agents/*.md from loading as Claude agents),
                                  commands "./claude/commands/",
                                  skills ["./claude/skills/", "./.opencode/skills/graphify/"], hooks "./claude/hooks.json",
                                  mcpServers "./.mcp.json"
.claude-plugin/marketplace.json   plugins: opencode-agents (source "./"),
                                  caveman (github, sha), ponytail (github, sha)
claude/agents/*.md                wrappers; body "Read `${CLAUDE_PLUGIN_ROOT}/agents/<role>.md` first"
claude/commands/*.md              moved from .claude/commands/
claude/pm-context.md              PM orchestrator text, trimmed to < 10,000 chars
claude/hooks.json                 exec form only (command "node" + args):
                                  SessionStart(startup|clear|compact): factory-init.mjs --sync --hook
                                    (prints pm-context.md as additionalContext);
                                  PreToolUse: claude/hooks/rtk-hook.mjs
claude/hooks/rtk-hook.mjs         finds rtk on PATH, pipes stdin, exit 0 if missing
.mcp.json                         jira, context7, repomix, mermaid, excalidraw, codegraph
bin/factory-init.mjs              implementation; bin/factory-init, bin/factory-init.cmd launchers
tools.lock.json                   rtk version + sha256 per OS/arch
templates/envrc                   direnv template
.opencode/plugins/factory-sync.js OpenCode trigger
.gitattributes                    * text=auto eol=lf (lock hashes are LF bytes)
```

The PM text must use namespaced subagent types (`opencode-agents:architect`,
...). Canonical `agents/*.md` stay unchanged. The PM text (~270 lines today)
exceeds the 10,000-char `additionalContext` cap; it is split: a short core in
`additionalContext` plus a `pm` skill holding the full workflow.

### Project `.envrc` template (Linux/macOS)

```sh
dotenv_if_exists
[ -f .factory/bin/factory-init.mjs ] && node .factory/bin/factory-init.mjs --sync --hook "$PWD"
```

### Migration steps (files that change)

1. Fix `opencode.json` to the v2 schema (`mcp.servers`, `disabled`,
   `plugins`) and README `plugin` -> `plugins`. Separate story; prerequisite.
2. Add `bin/factory-init.mjs` (Node stdlib, no `package.json`), launchers
   `bin/factory-init` and `bin/factory-init.cmd`; port `bin/skills-verify`
   into it; keep the old bash body only until parity tests pass.
3. Add `.claude-plugin/plugin.json` (with `dependencies` and an explicit
   `agents` array),
   `.claude-plugin/marketplace.json` (3 entries, pinned `sha`), `.mcp.json`
   (incl. codegraph via npx, one entry), `claude/hooks.json` (exec form),
   `claude/hooks/rtk-hook.mjs`, `claude/pm-context.md` (< 10,000 chars) and a
   `pm` skill for the rest.
4. Move `.claude/agents/*` -> `claude/agents/*` and rewrite each body path to
   `${CLAUDE_PLUGIN_ROOT}/agents/<role>.md`. Move `.claude/commands/*` ->
   `claude/commands/*`.
5. Vendor caveman's OpenCode plugin (file list in Bundling, same sha as the
   Claude entry) plus its skills and always-on rules, and rtk's `rtk.ts`, into
   `.opencode/` with upstream LICENSE/NOTICE; add their hashes to
   `agents/skills-lock.json`. Add `.opencode/plugins/factory-sync.js`
   (`export default { id, setup }`, `spawnSync("node")`).
5a. Add `.gitattributes` (`* text=auto eol=lf`) before any lock hash is
   recorded (CRLF checkout changed hashes in BOOT-000).
6. Add `ponytail` (exact version) and `codegraph` MCP to factory
   `opencode.json`. Add `tools.lock.json` and `templates/envrc`.
7. Reduce factory `.claude/settings.json` to `extraKnownMarketplaces`
   (relative `path`) + `enabledPlugins` (the factory dogfoods its own plugin
   from `./`; register it with `--scope local`, never `--scope project`).
8. README: replace install sections with the bootstrap below, for both
   shells. Use namespaced agent names (`opencode-agents:<role>`) only on the Claude side: `claude/pm-context.md`, the `pm` skill and root `CLAUDE.md`. `agents/pm.md` stays unchanged, because OpenCode agent names have no namespace (user decision 8).
9. `.github/workflows/ci.yml`: matrix `ubuntu-latest`, `macos-latest`,
   `windows-latest` (pwsh and Git Bash, `core.autocrlf=true`): the **real**
   `node bin/factory-init.mjs --sync` then `--check` on a fixture project
   (BOOT-000 only proved a stand-in), `claude plugin validate .`, the
   codegraph `initialize` probe, and OpenCode loading the vendored caveman
   and `rtk.ts` plugins on all 3 OSes.
10. Release Manager: bump `.claude-plugin/plugin.json` `version` per release
    (installed plugins are cached by version for git sources); bump pins in
    `marketplace.json`, `opencode.json`, `tools.lock.json` deliberately, with
    Security review.
11. Existing users: remove `~/.config/opencode/agents` and `commands`
    symlinks, user-scope caveman/ponytail installs, `rtk init -g` hooks and
    global codegraph MCP after migrating each project; `--check` lists them.

Bootstrap for a new project (one time):

```sh
# Linux/macOS (bash/zsh) and Windows (Git Bash or PowerShell): same commands
git submodule add https://github.com/<org>/opencode-agents .factory
node .factory/bin/factory-init.mjs --sync .
node .factory/bin/factory-init.mjs --install-tools   # optional: rtk
direnv allow                                         # Linux/macOS only, optional
```

Teammates: `git clone --recurse-submodules`, then one
`node .factory/bin/factory-init.mjs --sync .` (local-scope marketplace
registration + project-scope plugin install, codegraph pre-warm, `.opencode/`
copies). After that, triggers keep it in sync. Re-run `--sync` after a
submodule update that changes the codegraph pin (hook mode says so).

## Consequences

- **Positive:**
  - Per-project version pin (submodule SHA) covers factory, caveman,
    ponytail, codegraph and rtk on both platforms.
  - No symlinks: same behavior on Linux, macOS and Windows.
  - One runtime (Node) that every bundled tool already needs.
  - Claude Code gets agents, commands, skills, hooks, MCP and the two
    third-party plugins from one project-scope install; path bug in wrappers
    is fixed by `${CLAUDE_PLUGIN_ROOT}`.
  - Secrets are never written over; `.env` stays per project and git-ignored.
  - `--check` is one verification entry point for humans, hooks and CI.
- **Negative:**
  - Submodule friction (`--recurse-submodules`, detached HEAD, updates need a
    commit).
  - Not zero-touch: one manual `--sync` per clone (Claude plugin install
    cannot be automated from project settings), plus trust/`direnv allow`.
  - Generated copies in `.opencode/` can be stale until the next trigger.
  - OpenCode trigger via plugin: synced agents apply in the same start;
    config, plugin, command and skill changes are assumed to need the next
    start.
  - codegraph MCP depends on a warm npx cache; a cold or broken cache shows
    as a failed MCP connect (the session itself never blocks).
  - Subagent names change to `opencode-agents:<role>` in Claude Code.
  - Windows requires Git for Windows and Node on PATH.
  - rtk binary remains a per-machine install (pinned and checked, not shipped).
- **Risks:**
  - Security: a project-scope plugin with hooks, MCP and auto-installed
    dependencies runs code on every collaborator's machine after trust, and
    `--sync --hook` writes files at session start. Security gate must review
    every change to `claude/hooks.json`, `.mcp.json`, `marketplace.json` pins,
    vendored plugins and `factory-init.mjs`.
  - Licensing: vendored caveman (Apache-2.0) and rtk shim (Apache-2.0) need
    LICENSE/NOTICE kept; rtk full binary includes BUSL-1.1 code, so it is
    never redistributed.
  - Items left UNPROVEN by spike BOOT-000 (see Spike results) may still
    change details; none blocks the design. Conditions C1-C3 (Go/No-Go)
    track the ones with story impact.
  - Double wiring if users keep global installs (duplicate hooks, double rtk
    rewrite, duplicate agents). `--check` warns; migration step 11 removes.
- **Follow-ups:**
  - DevOps spike BOOT-000: done 2026-12-04 (Linux local + GitHub Actions
    ubuntu/macos/windows instead of a Windows 11 VM; see Spike results).
  - Stories for migration steps 1-11. Security review of hooks/MCP/pins.

### Spike checklist (BOOT-000 results, 2026-12-04)

Ticked = settled (proven or disproven). Unticked = UNPROVEN, with the reason.
Evidence keys: **L** = `spike/evidence/linux-local.txt` (Arch, Claude Code
2.1.336, OpenCode 2.4.4); **CI** = workflow `spike-boot-000`, runs listed in
"Spike results" (ubuntu, macos, windows; Windows steps in pwsh **and** Git
Bash with `core.symlinks=false`, `core.autocrlf=true`); `RESULT <label> <key>`
lines come from `spike/claude-e2e.mjs` and `spike/opencode-e2e.mjs`.

Claude Code:

- [x] Local-path marketplace from `./.factory` at project scope: path resolves
      relative to project root; plugin loads in place; plugin source `"./"`
      (marketplace root = plugin root) is accepted.
      **PARTLY DISPROVEN.** Loads in place (`Read from: .../.factory`,
      `CLAUDE_PLUGIN_ROOT=<proj>/.factory`) and `"./"` is accepted: proven on
      all 3 OSes. But `marketplace add ./.factory --scope project` writes an
      **absolute** path into committed settings, and a fresh clone cannot
      install from a relative path in committed settings before trust
      ("not found in marketplace"). Working pattern, proven on all 3 OSes:
      commit `extraKnownMarketplaces` with `"path": "./.factory"` +
      `enabledPlugins`, then per clone `marketplace add ./.factory --scope local`
      and `install --scope project` (CI `committed_settings_still_relative = true`,
      `install_ok = true`). Also: `agents` must be an array of `.md` files. (L, CI)
- [x] `dependencies: ["caveman", "ponytail"]` resolve against re-exported
      github entries in the same local marketplace and install at project
      scope, pinned by `sha`. **PROVEN** (all 3 OSes): `+ 2 dependencies:
      caveman, ponytail`, `Scope: project`, `installed_plugins.json`
      `gitCommitSha` = pinned `41d4d9afb04a` / `ebd8654c2c62`. Note: caveman at
      that sha is 5.1.0 (not 4.1.0) and warns that its pnpm-lockfile packages
      are not installed; its hooks still run. (L, CI)
- [x] Namespaced agents work; `${CLAUDE_PLUGIN_ROOT}` expands in agent bodies.
      **PROVEN** (all 3 OSes): `opencode-agents:probe` listed; model request
      body holds ``Read `<proj>/.factory/agents/canon.md` `` (Windows:
      `D:/a/.../.factory/agents/canon.md`). Captured with a local fake API
      (`spike/fakeapi.mjs`), no login. (L, CI `*_agent_body_path`)
- [x] Exec-form hook (`args`) expands `${CLAUDE_PLUGIN_ROOT}` and runs `node`
      on Windows without Git Bash on PATH, and in Git Bash. **PROVEN** for
      launches from pwsh and Git Bash, and with Git removed from `PATH`
      (`nogitbash_hook_markers = ["ss-exec","ss-shell"]`; exec-form
      `PATH_HEAD` has no `Git\usr\bin`, so no shell). A machine with **no Git
      Bash installed** stays UNPROVEN: Claude finds Git Bash at its standard
      path even off `PATH` and with a bogus `CLAUDE_CODE_GIT_BASH_PATH`
      (`badbashpath_*`); the runner cannot uninstall Git. (CI)
- [ ] Whether Claude prompts to install `enabledPlugins` after trust (if yes,
      the manual first `--sync` step shrinks). **UNPROVEN**: needs the
      interactive trust dialog plus a login; CI and `-p` cannot drive it.
      Keep the manual first `--sync`.
- [x] SessionStart under `claude -p` (CI) fires or not. **PROVEN: fires** on
      all 3 OSes, even with "Not logged in"; both hooks' `additionalContext`
      reach the model request (`*_ctx_exec_in_request = true`). (L, CI)
- [x] `PreToolUse` `rtk hook claude` from plugin hooks equals the global
      `rtk init -g` behavior; missing `rtk` exits 0 silently. **PARTLY
      DISPROVEN.** Same binary and stdin, so same output (rtk-oss output is
      byte-identical to full rtk for 9 commands; Windows rtk-oss emits the
      same `updatedInput`). The guarded shell form exits 0 silently without
      rtk in bash on all OSes (`rtk_guard_missing = {"rc":0,"stdout":""}`).
      It is **invalid in PowerShell** (`Could not find a part of the path
      'D:\dev\null'`), so it breaks if Claude ever falls back to PowerShell.
      The global hook matcher is `Bash|Read`; `Read` only matters with full-rtk
      pipelines. A live tool call through the plugin hook was not driven
      (needs a model turn). (L, CI)
- [x] caveman hooks on native Windows run under Git Bash (path `sed` fix).
      **PROVEN**: caveman state files (`.caveman-sessions`,
      `.caveman-history.jsonl`) are created by its POSIX shell-form hooks on
      Windows from pwsh and Git Bash launches (`MSYSTEM=UCRT64`). (CI)
- [x] `.mcp.json` `npx` on native Windows: direct or needs `cmd /c`.
      **PROVEN: direct `npx` works in Claude Code**; `cmd /c` is not needed
      (both forms `✔ Connected` on Windows, run 1 and run 3). Raw Node
      `spawn('npx')` without a shell fails with `ENOENT` on Windows, so our own
      scripts must use `shell: true` or `npx.cmd`. Failed connects seen in
      some runs on every OS have one cause, see next item. (CI)
- [x] codegraph via `npx -y @colbymchenry/codegraph@<pin> serve --mcp`
      starts within the MCP timeout on a cold npm cache. **DISPROVEN as
      reliable.** Cold `initialize` takes 21.6-28.8 s against Claude's 30 s
      timeout (L: once `✔ Connected` at 28.4 s, once `timed out after
      30000ms`; CI Windows 28.8 s). Worse: when a session ends while npx is
      still installing, the npx cache is left broken and every later start
      fails fast with `codegraph: not found` / `Connection closed` (CI run 3
      `mcp_diag` on Linux, macOS, Windows pwsh). Warm start: 0.4-6 s. Claude
      connects MCP servers asynchronously, so the session itself never
      blocks. (L, CI)

OpenCode:

- [x] `.opencode/opencode.json` vs root `opencode.json` precedence and merge.
      **PROVEN** (all 3 OSes): both merge; order global, `opencode.json`,
      `.opencode/opencode.json`, `.opencode/`; `.opencode/opencode.json` wins
      (`prec_winner = prec-from-dot`). (L, CI)
- [x] Legacy vs v2 schema acceptance (`mcp.<n>` vs `mcp.servers.<n>`).
      **PROVEN: both accepted** in 2.4.4; legacy is normalized
      (`legacy_mcp_normalized = true`, `legacy_plugin_key_normalized = true`)
      and the legacy-shaped MCP server is spawned. (L, CI)
- [x] Plugin module runs at load so `factory-sync.js` can call `--sync`;
      `.opencode/agents` changes picked up on next start. **PROVEN, better
      than expected**: the module runs under Bun at load, `spawnSync('node')`
      works on all 3 OSes (`factory_sync_plugin rc=0`, 45-108 ms), and the
      written agents are listed in the **same** start
      (`synced_agent_count = 4`). Second start is a no-op (`written: 0`). A
      2.x plugin needs `export default { id, setup }`. (L, CI)
- [x] Vendored caveman OpenCode plugin loads from `.opencode/plugins/`
      (self-contained, no global paths); its source path in the caveman repo.
      **PARTLY DISPROVEN.** Source path: `src/plugins/opencode/` +
      `src/hooks/caveman-config.js` and `caveman-parse.js` (copied as `.cjs`).
      The plugin dir loads from `.opencode/plugins/caveman/` (`server.js`)
      without error on Linux. Not self-contained: it writes its mode flag to
      the **user-level** OpenCode config dir (`$OPENCODE_CONFIG_DIR`, else
      `$XDG_CONFIG_HOME/opencode`, else `~/.config/opencode`), and its
      always-on rules come from an installer-written `~/.config/opencode/AGENTS.md`.
      Listing the dir also in `plugins` loads it **twice**. (L)
- [x] Vendored `rtk.ts` works project-local; behavior when `rtk` is missing.
      **PROVEN for load**: `.opencode/plugins/rtk.ts` (default export id
      `rtk`) loads with and without `rtk` on `PATH`; the shim resolves rtk
      from `PATH` only and skips rewriting when absent. A rewrite inside a
      live session was not driven (needs a model turn). (L)
- [x] `plugins: ["@dietrichgebert/ponytail@5.3.3"]` pins exactly (no update).
      **PROVEN**: installed lazily on the first session (not by `debug`
      commands) into `.cache/opencode/npm/@dietrichgebert/ponytail@5.3.3`,
      `package.json` version `5.3.3`. The 24 h update window itself was not
      observed. (L)
- [x] Native Windows: OpenCode runs, finds `.opencode/` copies, launches
      `node` and `npx` MCP servers. **PROVEN except npx**: OpenCode 2.4.4
      runs from pwsh and Git Bash, merges configs, loads
      `.opencode/plugins/factory-sync.js`, lists the 4 synced agents and
      spawns both `node` MCP servers (`spawned win32`). An `npx` MCP server
      under OpenCode on Windows is **UNPROVEN**: no connect or error line
      within the short `debug agents` session (it connected on Linux local
      after a cache pre-warm). (CI)
- [x] `OPENCODE_CONFIG_DIR` existence (would remove the need for copies).
      **PROVEN: exists**, but it **replaces** the global config dir and is
      env-only (needs direnv or a launcher; none on Windows). It does not
      remove the need for copies. (L)

Cross-platform / tools:

- [x] `factory-init.mjs --sync` then `--check` green on Linux, macOS, Windows
      (PowerShell and Git Bash), with `core.symlinks=false`, CRLF checkout
      (`core.autocrlf=true`) not breaking hashes (`.gitattributes` `eol=lf`
      for hashed files if needed). **PROVEN with a stand-in**
      (`spike/sync-probe.mjs`, same manifest design): `--sync` then `--check`
      `ok:true` on all 3 OSes and both Windows shells; hook mode never
      overwrites a user edit (self-test). **CRLF breaks lock hashes**: on
      Windows a plain text file checks out with CRLF and hashes
      `6612d9c9...` instead of the LF `e9024f1a...`; under `eol=lf` it
      matches. Copies stay self-consistent, but OpenCode agent bodies get
      `\r\n`. Needs `.gitattributes` `eol=lf`. (CI)
- [x] Hook-mode no-op path < 1 s on Windows. **PROVEN**: wall time incl.
      Node start 88-96 ms (Git Bash), 95-124 ms (pwsh); Linux 44-47 ms,
      macOS 92-110 ms. (CI `HOOK_NOOP_WALL_MS`)
- [x] rtk Windows release asset exists and matches `checksums.txt`; else
      `winget install rtk-ai.rtk --version <pin>` works with a pinned version.
      **PROVEN**: `rtk-oss-x86_64-pc-windows-msvc.zip: OK` against
      `checksums.txt` (v1.3.0) on the Windows runner; `rtk.exe hook claude`
      rewrites `git status`. `winget install --id rtk-ai.rtk --version 1.2.0`
      works (`rtk 1.2.0`), but it installs the **full** build. (L, CI)
- [x] `rtk-oss` vs full `rtk`: feature gap for our use (hook rewriting); `rtk-oss` release assets per OS (incl. Windows) and whether winget offers an `rtk-oss` package.
      **Documented** in "Spike results / rtk-oss". No gap for Bash hook
      rewriting; winget has **no** `rtk-oss` package. (L, CI)
- [x] direnv PowerShell hook usable as optional extra (not required).
      **PROVEN, with caveats**: direnv 2.38.2 Windows exe + `direnv hook pwsh`
      (pwsh >= 7.2) loads `.envrc` on `Set-Location`
      (`SPIKE_DIRENV after cd = 'loaded'`). It needs `XDG_CONFIG_HOME`,
      `XDG_DATA_HOME` and `XDG_CACHE_HOME` (else "couldn't find a
      configuration/cache directory"), evaluates `.envrc` with Git Bash, and
      exports the whole MSYS environment diff (`+PATH -Path`, `+COMSPEC
      -ComSpec`, `+MSYSTEM`, ...). Keep it optional and undocumented as a
      default; `factory-sync.js` is the Windows trigger. (CI run 3)

### Spike results (BOOT-000)

CI runs (workflow `.github/workflows/spike-boot-000.yml`, temporary; the PM
decides when to remove it):

- https://github.com/manuelcorvalan/agents/actions/runs/47364217533 (run 1: all probes)
- https://github.com/manuelcorvalan/agents/actions/runs/47365021131 (run 2: MCP stderr, bogus bash path)
- https://github.com/manuelcorvalan/agents/actions/runs/47365781130 (run 3: MCP diag with probe env, direnv with XDG dirs)
- https://github.com/manuelcorvalan/agents/actions/runs/47365704669 (cancelled, superseded by run 3)

Probe scripts: `spike/claude-e2e.mjs`, `spike/opencode-e2e.mjs`,
`spike/sync-probe.mjs`, `spike/fakeapi.mjs`, `spike/mcpprobe.mjs`,
`spike/mcpmarker.mjs`, fixture plugin `spike/fixture/factory/`. They use a
fake `HOME`/`USERPROFILE`/`XDG_*`, no login, no secrets and no paid service.

#### Disproven items: affected story and proposed design change

| Item | Story | Proposed design change |
|------|-------|------------------------|
| Marketplace path at project scope is written absolute; a committed relative path is not used by the CLI before trust | BOOT-005, BOOT-007, BOOT-011 | `factory-init --sync` writes the committed `.claude/settings.json` itself (`extraKnownMarketplaces.opencode-agents.source = {source: "directory", path: "./.factory"}` + `enabledPlugins`), then runs `claude plugin marketplace add ./.factory --scope local` and `claude plugin install opencode-agents@opencode-agents --scope project`. Never `marketplace add --scope project`. `--check` flags an absolute path in committed settings. |
| `plugin.json` `agents` cannot be a directory | BOOT-007, BOOT-008 | List every wrapper: `"agents": ["./claude/agents/pm.md", ...]`. Keep the list explicit, because it also stops Claude from loading the canonical OpenCode `agents/*.md` (default folder). `--check` verifies the list matches `claude/agents/*.md`. |
| Guarded rtk hook is POSIX shell, invalid under PowerShell | BOOT-004, BOOT-017 | Use an exec-form hook: `{"command": "node", "args": ["${CLAUDE_PLUGIN_ROOT}/claude/hooks/rtk-hook.mjs"]}`. The script finds `rtk` on `PATH` (with `PATHEXT` on Windows), pipes stdin to `rtk hook claude`, and exits 0 with no output when rtk is missing. Same pattern for the SessionStart hook (already exec form). Matcher stays `Bash` (rtk-oss has no `Read` pipeline). |
| caveman OpenCode plugin is not self-contained | BOOT-014 | Vendor `plugin.js`, `server.js`, `package.json`, `commands/` and `caveman-config.cjs` + `caveman-parse.cjs` into `.factory/.opencode/plugins/caveman/`, and caveman skills into `.opencode/skills/`. Do **not** also list it in `plugins` (double load). Ship the always-on ruleset in the project (`AGENTS.md` block or `instructions`) instead of `~/.config/opencode/AGENTS.md`. Accept the user-level mode flag file (state only, no code) and document it. |
| CRLF checkout changes file hashes | BOOT-012, BOOT-002, BOOT-003 | Add `.gitattributes` in the factory: `* text=auto eol=lf` (at least `agents/`, `commands/`, `.opencode/`, `claude/`, vendored plugins, `*.json` locks). `--check` hashes bytes as checked out, so it stays correct either way; the lock hashes need `eol=lf`. |
| winget has no `rtk-oss` package | BOOT-006 | Drop the winget fallback for the default path. `--install-tools` downloads `rtk-oss-<target>` from the GitHub release, checks `checksums.txt` and `tools.lock.json`, and installs to the user PATH. winget `rtk-ai.rtk` stays only as an explicit "full build (BUSL engine)" opt-in after Security sign-off. Windows arm64 has no rtk-oss asset: `--install-tools` reports "unsupported", never falls back silently. |
| codegraph cold `npx` start is not reliable within the 30 s MCP timeout, and an interrupted npx install breaks later starts | BOOT-016, BOOT-005 | Explicit `--sync` (never hook mode) pre-warms the pinned package: `npx -y @colbymchenry/codegraph@<pin> --version` with `shell: true` on Windows. `--check` runs an MCP `initialize` probe (like `spike/mcpprobe.mjs`) and, on `not found`, prints the fix (clear the `_npx` entry and re-run `--sync`). Keep plain `npx` in `.mcp.json` (no `cmd /c`). If the probe still fails often, switch to a pinned user-level install (`npm i -g @colbymchenry/codegraph@<pin>`, MCP command `codegraph serve --mcp`) under `--install-tools`. |
| Better than assumed: OpenCode plugin changes apply in the same start | BOOT-013 | Update Decision 6 and Consequences: no "next start" lag. `factory-sync.js` must `export default { id: "factory-sync", setup }` and run the sync with `spawnSync("node", [...])` at module load (`process.execPath` there is the OpenCode/Bun binary, not Node). |

#### rtk-oss vs rtk (AC-6)

- **Contents** (upstream README "Editions and licence", v1.3.0): `rtk` =
  hook core + every command filter + pipeline engine (Apache-2.0 + BUSL-1.1);
  `rtk-oss` = hook core + every command filter, **no engine** (Apache-2.0
  only). Both install a binary named `rtk`, so they cannot coexist.
- **Hook rewriting (our use): no gap.** `rtk hook claude` output for `git
  status`, `ls -la`, `cat README.md`, `grep -rn foo .`, `cargo test`, `npm
  test`, `gh pr list`, `find . -name x`, `echo hi` is byte-identical between
  rtk-oss 1.3.0 and rtk 1.3.0. `rtk hook opencode` exists in both.
- **What rtk-oss lacks:** subcommands `pipeline`, `methods`, `plugins`,
  `tasks`. So no pipelines: no `Read`/`Grep`/`Glob` compression in Claude
  Code (today's global matcher `Bash|Read` only pays off with the full
  build), no `rtk bulk-read` / `rtk code-write` delegation, no rtk-proxy
  integration.
- **Release assets (v1.3.0):** rtk-oss for Linux x86_64 musl, aarch64 gnu +
  musl, macOS x86_64 + aarch64, Windows x86_64 (`.zip` with `rtk.exe` +
  `LICENSE`), plus `.deb`/`.rpm`. No Windows arm64 and no Linux x86_64 gnu
  build (musl is static, fine). All listed in `checksums.txt`; CI verified
  the Linux musl, macOS aarch64 and Windows zip hashes.
- **winget:** only `rtk-ai.rtk` (full build, versions 0.36.0 to 1.3.0,
  pinned `--version` works). No `rtk-oss` package (`winget search rtk-oss`:
  "No package found"). Homebrew offers `rtk-ai/tap/rtk-oss`; `install.sh`
  accepts `RTK_EDITION=oss`.

#### Still UNPROVEN after the spike

- Claude install prompt for `enabledPlugins` after the trust dialog
  (interactive + login).
- Claude on a Windows machine with **no** Git Bash installed (runners ship
  Git; Claude finds it even off `PATH`).
- A live Bash tool call through the plugin `PreToolUse` rtk hook, and a live
  rewrite through the vendored `rtk.ts` (both need a model turn; the hook
  commands themselves were proven offline).
- caveman OpenCode plugin and `rtk.ts` load on macOS/Windows (proven on Linux
  only; the same loader path is proven on all 3 OSes by `factory-sync.js`).
- OpenCode plugin APIs that register agents/commands/MCP at runtime, and a
  session-start event (not needed by the copy design).
- ponytail's 24 h npm update window (exact pin proven; time window not
  observed).
- An `npx` MCP server under OpenCode on Windows (node MCP servers are proven).

#### Go/No-Go

**GO, with the design changes above.** No item blocks the architecture:
submodule + local-path marketplace + project-scope plugin with dependencies,
SessionStart hook, `${CLAUDE_PLUGIN_ROOT}` paths, OpenCode copies with a
manifest and a load-time plugin trigger all work on Linux, macOS and Windows
(pwsh and Git Bash). The disproven items change how settings are written,
how hooks are invoked, how caveman is vendored, how rtk is installed and how
MCP npx is started; none changes the Decision's structure. BOOT-001..023 stay
valid; BOOT-004, 005, 006, 007, 008, 011, 012, 013, 014, 016 and 017 take the changes listed; BOOT-002/003 take the `.gitattributes` note.

#### Architect review and sign-off (2026-12-04)

Accepted: every design change in the table above, folded into Decision,
`--sync`/`--check`, Bundling, plugin layout, Migration and Consequences.

Spike conclusions rejected or narrowed:

1. **codegraph root cause is a hypothesis, not proven.** No probe killed npx
   mid-install on purpose. The evidence also fits a **concurrent npx** race on
   one `_npx` entry: Windows ran `codegraph` and `codegraph-cmd` at once on
   the same cache, and several short `-p` sessions each spawned the server.
   Run 1 Linux/macOS already failed fast (`mcp_list_ms_cold = 1217`,
   `Connection closed`) after the `-p` sessions on a fresh cache. Both causes
   lead to the same fix (serial pre-warm, one entry per package, probe in
   `--check`), so the design holds; the root-cause wording is downgraded.
   Residual risk the spike did not name: a submodule update that bumps the
   codegraph pin makes the next MCP start cold again; hook mode now reports it.
2. **"Same start, no next-start lag" is narrowed to agents.** Only
   `.opencode/agents/` was proven in the same start. Config, plugins,
   commands and skills written at plugin load are not proven; Decision 6
   keeps "next start" for them.
3. **"`--sync` then `--check` green on all OSes" proved the design, not the
   tool.** It used `spike/sync-probe.mjs`. The real `factory-init.mjs` must
   pass the same matrix (Migration step 9).
4. **caveman version drift.** The pinned sha is 5.1.0, not the 4.1.0 the
   table assumed, with a pnpm-lockfile warning. Pin must be chosen on purpose.

UNPROVEN list review: acceptable to proceed. The trust-dialog install prompt
and "no Git Bash installed" only affect convenience (manual `--sync` stays;
Git for Windows is a prerequisite). Live rtk rewrites reuse the proven
hook commands. Runtime-registration APIs and the ponytail 24 h window are not
used by the design. Two items carry story impact and become conditions.

**Verdict: GO with conditions.** All closed 2026-12-04; status `accepted`.

- **C1 (BOOT-006, BOOT-017):** CLOSED 2026-12-04. User re-confirmed
  `rtk-oss`: matcher `Bash`, `--install-tools` downloads `rtk-oss`.
- **C2 (BOOT-016, BOOT-005):** CI matrix shows the codegraph `initialize`
  probe green on all 3 OSes after `--sync` pre-warm. If it fails in more than
  1 of 3 runs per OS, the pinned `npm i -g` fallback becomes the default.
  CLOSED 2026-12-04: BOOT-018 CI run 47390187210, probe 24/24 green
  (3/3 on each of 8 legs: ubuntu/macos/windows x Node 22/lts x bash/pwsh),
  469-1146 ms. No fallback needed.
- **C3 (BOOT-013, BOOT-014):** CI proves an `npx` MCP server under OpenCode
  on Windows and the vendored caveman/`rtk.ts` plugins loading on macOS and
  Windows; else OpenCode on Windows uses the C2 fallback command.
  CLOSED 2026-12-04: same run, codegraph via npx reached `connected` under
  OpenCode 2.4.4 on all legs (Windows bash and pwsh, 5.9-6.5 s); caveman,
  `rtk.ts` and `factory-sync.js` loaded with no plugin errors on all 3 OSes.

Signed: Architect, 2026-12-04.

## Open questions (still open)

None. Decision 6 re-confirmed (`rtk-oss`) on 2026-12-04; all questions
answered (see User decisions).

## Alternatives considered

- **Keep global symlink into `~/.config/opencode`** — rejected: one factory
  version per machine, silent cross-project re-pointing, no Windows.
- **git subtree** — rejected: heavy merges, factory history in the project.
- **Plain symlink `.factory -> ~/opencode-agents`** — rejected: not
  committable, breaks for teammates, CI and Windows.
- **npm/pipx package** — rejected: no build step (ADR-0004); OpenCode still
  needs files on disk in the project.
- **Claude Code plugin only, from a GitHub marketplace** — rejected as sole
  mechanism (no OpenCode); kept as fallback for Claude-only projects.
- **OpenCode plugin registering agents/commands/MCP at runtime** — rejected:
  capability UNPROVEN (not tested in BOOT-000; the copy design does not
  need it).
- **Symlinks / junctions for `.opencode/`** — rejected: Windows admin or
  Developer Mode, `core.symlinks=false`, junctions only cover directories.
- **Python or PowerShell+bash bootstrap** — rejected: second runtime or two
  implementations (see "Why Node").
- **Vendoring caveman/ponytail Claude plugins into the factory** — rejected:
  dependencies + re-exported marketplace entries pin them without copying
  code; less to keep in sync.
- **Redistributing the rtk binary in the factory** — rejected: BUSL-1.1
  engine in the full build, repo bloat, per-OS artifacts.
- **direnv on Windows as the trigger** — rejected as required path: upstream
  supports Unix-like OS only; PowerShell hook is optional extra.
- **git `post-checkout` / `post-merge` hooks** — rejected: not cloned, need
  the same manual install, fire less often.
