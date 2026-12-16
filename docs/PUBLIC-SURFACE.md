# ESsemble

ESsemble is the composition layer for the ES* toolkit. It selects components, resolves their dependencies, builds one deterministic bundle, and verifies the result. It is not a runtime, compiler, or linker: ESTC checks and compiles, ESPACK composes, and COMTool executes against a live host. Version 0.2.1, the manifest-cache and release-provenance hardening update. The npm package remains private and ships no root LICENSE; release publication does not grant redistribution rights.

## Non-goals

- Not a monorepo. Every component stays independently versioned and usable on its own. Resolution never merges the repos into one codebase.
- ArcFit is a downstream consumer, not a component.
- ESOBF is preview and workspace-local. Do not distribute it until it has a public git source.

## Install, build, and test

Node 20 or newer is required. From this folder:

- `npm install`
- `npm test`
- `npm run validate`
- `npm run verify` (validate, test, and doctor)
- `npm run doctor`
- `npm run readme:check`
- `npm run publication:audit`

Run the CLI with `node bin/essemble.mjs <command>` or through the `essemble` bin entry.

## CLI

- `init [--force]` creates essemble.json
- `add|remove <spec...> [--entry NAME] [--project-dir PATH]`
- `list [--json]` lists catalog components
- `profiles [--json]` lists minimal, runtime, and full profiles
- `tools [--json]` reports estc, espack, and comtool readiness
- `check [FILE...] [--entry NAME] [--json]`
- `compile [--config PATH] [--out PATH] [--timeout-ms MS] [--json]` (default timeout 120s, range 100-3600000 ms)
- `run [FILE] [--entry NAME] [--timeout-ms MS] [--target ID] [--host illustrator] [--effects CLASS] [--json]` (default timeout 60s)
- `resolve [--entry NAME] [--profile NAME] [--use a,b] [--scopes ...] [--json]` (default minimal profile, runtime scope)
- `lock [--use a,b] [--entry NAME] [--json]` writes essemble.lock.json v2
- `build [--entry NAME] [--use a,b] [--target illustrator-win-x64] [--native prefer|portable|require] [--out] [--manifest-out] [--receipt] [--name] [--json]`
- `verify [RECEIPT] [--rebuild] [--allow-external-sources] [--json]` (strict hash checks on plugins, outputs, inputs, sources, and linker)
- `live [RECEIPT] [--launch] [--timeout-ms MS] [--target] [--evidence] [--allow-external-sources] [--json]` (COMTool V2 probe or ESTC fallback)
- `doctor [--profile] [--use] [--scopes] [--all] [--json]` (blocks on modified git checkouts or revision mismatch)
- Global flags: `--project-dir PATH`, `--allow-plugins` (trusted plugins only), `--json`, `--allow-external-sources` (verify and live only)

Exit code is 1 on error, including check and doctor failures.

## essemble.json
schemaVersion:1, target (host/platform/arch or string default illustrator-win-x64), native (prefer|portable|require), plugins (relative .mjs), toolProviders, entries (name→{use[], compiler{config,out}, target, native, out/manifestOut/receipt}).

## registry/catalog.json
schemaVersion:1, dependencyScopes (runtime/build/compose/native/optionalRuntime/validation/benchmark/prototype/integration), components: id, displayName, kind, status (stable/preview), source (git/workspace), capabilities, dependencies per scope. ESOBF is preview and workspace-local; it is not distributable.

## essemble.lock.json
schemaVersion:2, generatedAt, components: sourceType(git/workspace), url/branch/revision, release (version/tag/tagCommit/repository/manifests[] with sha256/bytes/variant/composer/entries). Some releases are present and many are null. The lock is written to the consumer root or the framework default.

## Profiles
- minimal: selection:[], scopes:["runtime"]
- runtime: selection 14 primitives, scopes runtime
- full: selection 21 published components, scopes all lanes; ESOBF remains an optional workspace-only preview

## Receipt
schemaVersion:1, tool, toolAdapters, plugins[], target, requested/closure/groups, inputs[], sources[] (with sha256/bytes/dependencies), linker (espack sourceFiles+revision), compiler (optional), resolved (libraries/payloads/accelerator/capabilities/diagnostics), verification, outputs (bundle/manifest with path/bytes/sha256). verifyReceipt enforces exact matches, rebuilds with same providers, runs ESTC on rebuilt text, checks linker modules.

## Rules for contributors
Keep every component independently versioned. Do not collapse the repos into one codebase. Keep the ESB64 and ESPACK composition cycle explicit. Default resolution is the runtime lane only. `components/` are nested git checkouts. ArcFit is a consumer, not a component. ESOBF is not distributable until it has a public git source.

## Limits
- Source: 20 MiB, #include depth 64, Git files 256, dep nesting 128, graph 2048 items.
- Timeouts: 100–3600000 ms (COMTool default 60s, ESTC/live 120s/180s).
- Artifacts must stay inside project root (symlink-checked); --allow-external-sources for verify/live only.
- Plugins execute arbitrary Node (require --allow-plugins).
- No numeric error codes; all throw new Error(strings) or ESTC diagnostic codes.
- Git sources: pinned 40-hex commit, bare cache in .essemble/git, materialized to .essemble/sources, tracked files only, no symlinks/submodules.
- npm: exact version pin required, no install/lifecycle, metadata checksummed.
- Receipt is completion marker (published last); single-writer rollback on rename failure.

## Built-in tools
estc (check/compile via estc-worker), espack (compose via espack-*.mjs), comtool (live/run via sdk/node/index.mjs). Discovery order: env var → framework → sibling → package. COMTOOL_NODE_SDK_PATH overrides.

## Other contracts
- Directive scanning honors only real leading #target/#include lines and ignores comments and strings.
- Merge, build, and library loading come from ESPACK.
- Validation checks catalog, lock, profile, and gitmodules consistency.
- There is no LICENSE file.
- CI runs Node 22 with recursive submodules: validate, test, doctor, publication:audit, readme:check.
- essemble.json absent in root (doctor inspects all catalog).

Errors are strings, not numeric codes. Plugin modules are trusted only when you pass `--allow-plugins`. Nested `components/` checkouts are independent repos.