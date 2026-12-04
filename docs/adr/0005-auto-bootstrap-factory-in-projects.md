# ADR-0005: Auto-bootstrap the factory when a project includes it

- **Status:** proposed (moves to `accepted` after the DevOps spike passes)
- **Date:** 2026-12-04 (rev. 2, same day: user decisions applied)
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
   and README uses `plugin`. Whether OpenCode still accepts the legacy shape
   is UNVERIFIED.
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
| 6 | rtk build | **`rtk-oss`** (Apache-2.0 only), to avoid BUSL-1.1 on team machines. Spike still measures the feature gap; Security confirms the license. |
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
  prompts to install on trust: UNVERIFIED. `-p` does not count as trust.
- **Hooks on Windows:** `type: command` shell-form hooks run in Git Bash if
  installed, else PowerShell. Hooks accept `shell: "bash" | "powershell"`, and
  an exec form (`args`) that bypasses the shell. Git for Windows is
  recommended, not required, by Claude Code itself.
- **SessionStart:** matchers `startup|resume|clear|compact|fork`.
  `additionalContext` is capped at **10,000 characters**; above that Claude
  gets a file path plus a 2,000-char preview. SessionStart under `claude -p`:
  not documented (UNVERIFIED).
- No install-time plugin hook. `Setup` runs only with `--init`,
  `--init-only` or `--maintenance`. Plugin `bin/` is on the Bash tool PATH
  (not on hook PATH; that part UNVERIFIED).

OpenCode (opencode.ai/docs/config, /plugins, /agents):

- Configs are merged: global, then project files from farthest ancestor to
  nearest. Project config may be `opencode.json` or `.opencode/opencode.json`;
  precedence between the two: UNVERIFIED.
- `.opencode/agents/*.md`, `.opencode/commands/*.md`,
  `.opencode/skills/<n>/SKILL.md`, `.opencode/plugins/*.{js,ts}` are
  discovered. `.claude/skills` is also read.
- `plugins` accepts npm names (installed in background at startup; ranges and
  `latest` auto-update every 24 h), local dirs and `file://` URLs.
- `{env:VAR}` and `{file:path}` substitution works in JSON strings, relative
  to the config file dir.
- Plugin hooks that register agents/commands/MCP, a session-start event,
  `OPENCODE_CONFIG_DIR`, and native-Windows/symlink behavior: UNVERIFIED
  (pages missing or silent).

Tools (upstream READMEs/LICENSEs; local installs inspected):

| Tool | Upstream | License | Install paths documented |
|------|----------|---------|--------------------------|
| caveman 4.1.0 | `JuliusBrussee/caveman` (Claude marketplace `caveman`) | Apache-2.0 (+ MIT for pre-3.0 parts) | Claude plugin; OpenCode via `npx -y github:JuliusBrussee/caveman -- --only opencode`; `install.ps1` |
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
   marketplace.** The project registers `./.factory` as a marketplace at
   project scope and installs `opencode-agents` at project scope. caveman and
   ponytail come in as **plugin dependencies** re-exported by the factory
   marketplace (see Bundling).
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
     `--sync --hook` when OpenCode loads it. Changes apply on the next start.
   - CI: `--check`.
7. **Windows prerequisite: Git for Windows.** It is needed for submodules
   anyway, and it makes Claude hooks run in Git Bash, which caveman's hooks
   already require. `core.symlinks` does not matter because neither the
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
4. **No network, no binaries, no `claude plugin install` in hook mode.**
   Those run only from an explicit `factory-init --sync` or
   `factory-init --install-tools`.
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
| 6 | `claude plugin marketplace add ./.factory --scope project` and `claude plugin install opencode-agents@opencode-agents --scope project` (pulls caveman + ponytail as dependencies) | **no** |
| 7 | `npx -y @colbymchenry/codegraph@<pin> init` if `.codegraph/` is missing | **no** (prints hint) |
| 8 | Skill/vendor hash verification (ported `skills-verify`) | yes (report only) |

`--check`: same probes, no writes, plus tool presence/version (`node`, `git`,
`rtk`), duplicate global wiring (`~/.config/opencode/agents`, global
`rtk init -g` hook, user-scope caveman/ponytail, global codegraph MCP), and
the exact install command for anything missing.

`--install-tools`: explicit, interactive-safe installer for pinned binaries
(today only rtk; see Bundling). Never called by a hook.

`--global`: keeps today's `~/.config/opencode` behavior as explicit opt-in
(implemented with copies, not symlinks).

### Bundling: how each tool is "part of the factory plugin"

Pins live in the submodule: Claude side in `.claude-plugin/marketplace.json`
(`sha`), OpenCode side in `opencode.json` (exact npm versions) and
`agents/skills-lock.json` (vendored file hashes), binaries in
`tools.lock.json` (version + per-OS sha256).

| Tool | Claude Code | OpenCode | Per-OS notes |
|------|-------------|----------|--------------|
| **caveman** | Factory `marketplace.json` re-exports `caveman` (`github JuliusBrussee/caveman`, pinned `sha`). `opencode-agents` `plugin.json` declares `"dependencies": ["caveman"]`; installed at project scope with the factory plugin. Not vendored. | Vendor caveman's OpenCode plugin dir into `.factory/.opencode/plugins/caveman/` from the pinned release, with upstream `LICENSE` + `NOTICE` (Apache-2.0 §4), hashes in `skills-lock.json`. Copied by `--sync`. | Hooks run `node`; shell form uses `command -v`/`sed`, so Windows needs Git Bash (prerequisite). Source path of the OpenCode plugin inside the caveman repo: UNVERIFIED. |
| **ponytail** | Same pattern: re-exported entry (`github DietrichGebert/ponytail`, pinned `sha`), `"dependencies": ["ponytail"]`. Not vendored. | `"plugins": ["@dietrichgebert/ponytail@5.3.3"]` in factory `opencode.json` (exact version: no 24 h auto-update). | Hooks need `node`. Its `userConfig` (webhook, ledger) prompts per user at install; defaults keep data local. |
| **codegraph** | `.mcp.json` server `codegraph`: `npx -y @colbymchenry/codegraph@<pin> serve --mcp`. No separate binary install. | Same command under `mcp.servers.codegraph` in factory `opencode.json`. | Native Windows may need `cmd /c npx ...` for MCP stdio servers: UNVERIFIED. First-run npx download vs MCP startup timeout: UNVERIFIED. MIT, but we only reference it; integrity is npm registry integrity, not a factory-held hash. |
| **rtk** | Plugin hook `PreToolUse` (matcher `Bash`): `rtk hook claude`, guarded so a missing `rtk` exits 0. Replaces the user-global `rtk init -g` hook. | Vendor upstream `rtk.ts` shim (Apache-2.0, notice kept) into `.factory/.opencode/plugins/rtk.ts`; copied by `--sync`. Replaces `rtk init -g --opencode`. | **Binary is not redistributed** (full build bundles BUSL-1.1 engine). `--install-tools` downloads the pinned **`rtk-oss`** release from `github.com/rtk-ai/rtk`, checks sha256 against both upstream `checksums.txt` and `tools.lock.json`, installs to `~/.local/bin` (Linux/macOS) or `%LOCALAPPDATA%\Programs\rtk` + user PATH (Windows). Windows release asset: UNVERIFIED; fallback is guided `winget install rtk-ai.rtk --version <pin>`. Missing rtk degrades to no rewriting, never an error. |

Binaries (node, git, rtk) stay per machine: a plugin cannot ship them without
redistribution, and all hooks call them via PATH. What is per project is the
**wiring** (hooks, MCP entries, OpenCode plugins) and the **pinned version**,
which `--check` enforces.

### Claude Code plugin layout (in the factory repo)

```
.claude-plugin/plugin.json        name "opencode-agents", version = release semver,
                                  dependencies ["caveman", "ponytail"],
                                  agents "./claude/agents/", commands "./claude/commands/",
                                  skills "./.opencode/skills/", hooks "./claude/hooks.json",
                                  mcpServers "./.mcp.json"
.claude-plugin/marketplace.json   plugins: opencode-agents (source "./"),
                                  caveman (github, sha), ponytail (github, sha)
claude/agents/*.md                wrappers; body "Read `${CLAUDE_PLUGIN_ROOT}/agents/<role>.md` first"
claude/commands/*.md              moved from .claude/commands/
claude/pm-context.md              PM orchestrator text, trimmed to < 10,000 chars
claude/hooks.json                 SessionStart(startup|clear|compact): node factory-init.mjs --sync --hook
                                    (prints pm-context.md as additionalContext);
                                  PreToolUse(Bash): rtk hook claude (guarded)
.mcp.json                         jira, context7, repomix, mermaid, excalidraw, codegraph
bin/factory-init.mjs              implementation; bin/factory-init, bin/factory-init.cmd launchers
tools.lock.json                   rtk version + sha256 per OS/arch
templates/envrc                   direnv template
.opencode/plugins/factory-sync.js OpenCode trigger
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
3. Add `.claude-plugin/plugin.json` (with `dependencies`),
   `.claude-plugin/marketplace.json` (3 entries, pinned `sha`), `.mcp.json`
   (incl. codegraph via npx), `claude/hooks.json`, `claude/pm-context.md`
   (< 10,000 chars) and a `pm` skill for the rest.
4. Move `.claude/agents/*` -> `claude/agents/*` and rewrite each body path to
   `${CLAUDE_PLUGIN_ROOT}/agents/<role>.md`. Move `.claude/commands/*` ->
   `claude/commands/*`.
5. Vendor caveman's OpenCode plugin and rtk's `rtk.ts` into
   `.opencode/plugins/` with upstream LICENSE/NOTICE; add their hashes to
   `agents/skills-lock.json`. Add `.opencode/plugins/factory-sync.js`.
6. Add `ponytail` (exact version) and `codegraph` MCP to factory
   `opencode.json`. Add `tools.lock.json` and `templates/envrc`.
7. Reduce factory `.claude/settings.json` to `extraKnownMarketplaces` +
   `enabledPlugins` (the factory dogfoods its own plugin from `./`).
8. README: replace install sections with the bootstrap below, for both
   shells. Use namespaced agent names (`opencode-agents:<role>`) only on the Claude side: `claude/pm-context.md`, the `pm` skill and root `CLAUDE.md`. `agents/pm.md` stays unchanged, because OpenCode agent names have no namespace (user decision 8).
9. `.github/workflows/ci.yml`: matrix `ubuntu-latest`, `macos-latest`,
   `windows-latest`: `node bin/factory-init.mjs --sync` then `--check` on a
   fixture project; `claude plugin validate .` where the CLI is available.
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
`node .factory/bin/factory-init.mjs --sync .` (installs the Claude plugin
and writes `.opencode/`). After that, triggers keep it in sync.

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
  - OpenCode trigger via plugin applies changes on the next start, not the
    current one.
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
  - UNVERIFIED items (spike checklist) may change the design.
  - Double wiring if users keep global installs (duplicate hooks, double rtk
    rewrite, duplicate agents). `--check` warns; migration step 11 removes.
- **Follow-ups:**
  - DevOps spike (1-2 days, Linux + Windows 11 VM, see checklist).
  - Stories for migration steps 1-11. Security review of hooks/MCP/pins.

### Spike checklist (DevOps must prove; each item is currently UNVERIFIED)

Claude Code:

- [ ] Local-path marketplace from `./.factory` at project scope: path resolves
      relative to project root; plugin loads in place; plugin source `"./"`
      (marketplace root = plugin root) is accepted.
- [ ] `dependencies: ["caveman", "ponytail"]` resolve against re-exported
      github entries in the same local marketplace and install at project
      scope, pinned by `sha`.
- [ ] Namespaced agents work; `${CLAUDE_PLUGIN_ROOT}` expands in agent bodies.
- [ ] Exec-form hook (`args`) expands `${CLAUDE_PLUGIN_ROOT}` and runs `node`
      on Windows without Git Bash on PATH, and in Git Bash.
- [ ] Whether Claude prompts to install `enabledPlugins` after trust (if yes,
      the manual first `--sync` step shrinks).
- [ ] SessionStart under `claude -p` (CI) fires or not.
- [ ] `PreToolUse` `rtk hook claude` from plugin hooks equals the global
      `rtk init -g` behavior; missing `rtk` exits 0 silently.
- [ ] caveman hooks on native Windows run under Git Bash (path `sed` fix).
- [ ] `.mcp.json` `npx` on native Windows: direct or needs `cmd /c`.
- [ ] codegraph via `npx -y @colbymchenry/codegraph@<pin> serve --mcp`
      starts within the MCP timeout on a cold npm cache.

OpenCode:

- [ ] `.opencode/opencode.json` vs root `opencode.json` precedence and merge.
- [ ] Legacy vs v2 schema acceptance (`mcp.<n>` vs `mcp.servers.<n>`).
- [ ] Plugin module runs at load so `factory-sync.js` can call `--sync`;
      `.opencode/agents` changes picked up on next start.
- [ ] Vendored caveman OpenCode plugin loads from `.opencode/plugins/`
      (self-contained, no global paths); its source path in the caveman repo.
- [ ] Vendored `rtk.ts` works project-local; behavior when `rtk` is missing.
- [ ] `plugins: ["@dietrichgebert/ponytail@5.3.3"]` pins exactly (no update).
- [ ] Native Windows: OpenCode runs, finds `.opencode/` copies, launches
      `node` and `npx` MCP servers.
- [ ] `OPENCODE_CONFIG_DIR` existence (would remove the need for copies).

Cross-platform / tools:

- [ ] `factory-init.mjs --sync` then `--check` green on Linux, macOS, Windows
      (PowerShell and Git Bash), with `core.symlinks=false`, CRLF checkout
      (`core.autocrlf=true`) not breaking hashes (`.gitattributes` `eol=lf`
      for hashed files if needed).
- [ ] Hook-mode no-op path < 1 s on Windows.
- [ ] rtk Windows release asset exists and matches `checksums.txt`; else
      `winget install rtk-ai.rtk --version <pin>` works with a pinned version.
- [ ] `rtk-oss` vs full `rtk`: feature gap for our use (hook rewriting); `rtk-oss` release assets per OS (incl. Windows) and whether winget offers an `rtk-oss` package.
- [ ] direnv PowerShell hook usable as optional extra (not required).

## Open questions (still open)

None. All answered by the user on 2026-12-04 (see User decisions). The spike checklist remains.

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
  capability UNVERIFIED.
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
