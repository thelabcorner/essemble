# Publishing ESsemble

ESsemble is a standalone framework repository whose dependencies remain
independently versioned and distributed. Do not replace nested Git submodules
with copied source files during publication.

## Preflight

From the ESsemble checkout:

```bash
npm ci --ignore-scripts
npm run validate
npm test
npm run readme:check
npm run publication:audit
npm run publication:audit:remote
npm pack --dry-run --ignore-scripts
git status --short --branch
```

The local publication audit reads the staged Gitlinks, `.gitmodules`, and
`essemble.lock.json`; it does not modify nested repositories. The remote
mode checks that GitHub can serve each exact revision, including revisions
which are no longer the upstream HEAD.

The workspace-wide README synchronization script is optional and may touch
**other repositories**. Within ESsemble, `npm run readme:table` updates only
this repository's canonical toolkit table. The opt-in
`python scripts/sync-toolkit-table.py --check --include-components` reports
drift in nested README files without changing them. Never use
`--write --include-components` merely to make ESsemble's CI green.

### Synchronizing the independent ES* GitHub READMEs

The historical `/scripts/sync_toolkit_readmes.py` wrapper targets
`agent-skills/readme-spec/scripts/sync-toolkit-table.py`, which may be absent
in a slimmed-down workspace. The repository-local canonical table lives in
`scripts/sync-toolkit-table.py`, and the remote synchronizer uses that same
single-source definition:

```bash
# Read-only audit across all linked ES* repositories, including ESsemble.
python scripts/sync-es-repo-readmes.py --check

# Optional focused preview of exact proposed README changes.
python scripts/sync-es-repo-readmes.py --check --repos eson,essemble --diff

# Explicit, authenticated publication across all 22 linked repositories.
python scripts/sync-es-repo-readmes.py --publish

# Verify remote README content again after publication.
python scripts/sync-es-repo-readmes.py --check
```

The synchronizer requires an authenticated `gh` CLI with repository write
permissions. It operates on the current default-branch README of each
independent repository using the GitHub Contents API, a current content SHA
lease, and post-write content verification. It **never modifies local sibling
working trees**, stages their unrelated edits, force pushes, or rewrites the
independently versioned submodules. It writes only the canonical toolkit table
section and preserves other README text and newline conventions. This is a
cross-repository documentation operation: inspect the target list and diff
before passing `--publish`. A failed repository reports an error, does not
roll back previously verified changes to other repositories, and can be
retried idempotently. ESOBF remains excluded until it is publicly published.

## GitHub publication

Publish the parent repository to `thelabcorner/essemble`. The local `origin`
may already point to it even if GitHub has not yet created the repository.
Once the owner's GitHub authentication is working, inspect remote state:

```bash
gh auth status
gh repo view thelabcorner/essemble
```

If the remote repository does not exist, create it intentionally under the
correct account. Do not initialize it with a separate README, .gitignore,
or license, since those files would create divergent Git history:

```bash
gh repo create thelabcorner/essemble --public --description "Extensible framework for Adobe ExtendScript development"
git push --set-upstream origin main
```

If the repository already exists, inspect its default branch before pushing
to avoid overwriting someone else's changes. Never force-push. After the
push, verify that the remote `main` commit matches the local commit and
that CI passed on both supported operating systems.

An owner's GitHub token or interactive sign-in may be required. Do not
embed credentials into the repository, remotes, source files, or logs.
Connection and account authorization must be completed by the repository
owner. If GitHub rate limits a creation request, retry only after access is
restored; a local Git commit does not prove publication.

## Licensing and follow-up releases

This developer-preview checkout has no root `LICENSE` file. The owner must
choose and add the appropriate terms before presenting the source as
licensed open-source software; public GitHub visibility alone does not
grant redistribution or modification rights.

Publishing this Git repository does not publish the `essemble` npm package
or any of its component libraries. npm release credentials, version
management, package licensing, and release tags are separate decisions.

Keep independently maintained components on their pinned, fetchable
revisions, including when HEAD advances. Update exact pins only through
explicit dependency review, compatibility verification, and a separate
commit.


## Candidate-only T12 inventory (not a publication gate pass)

From the **isolated ESsemble checkout**, with exact component revisions available:

```bash
npm run distribution:audit:report
npm run distribution:archives:report
# Optional deliberately failing release-readiness assertion while holds remain:
node scripts/audit-distribution.mjs --pack --strict
```

The first command performs an offline, **read-only npm pack dry-run with all
lifecycle scripts disabled** for ESsemble and every component with npm metadata.
It records the exact local Git revision, root license file length/hash and
structural completeness check, declared npm license, `private` marker, source
package version, npm file inventory digest, suspicious packaged paths, and
owner-review obligations. It writes a candidate JSON receipt under
`evidence/t12-distribution-candidate.json`. It does **not** execute package scripts,
build releases, install dependencies, create npm tarballs, or publish anything.

The receipt describes checked-out **prebuild snapshots**, not fresh release
artifacts or complete third-party/native notice coverage. Its `releaseAccepted` field
is always false. `--strict` returns a nonzero status while outstanding license,
source, metadata or release-owner gates remain; it is not part of ordinary
portable `npm run verify` until those decisions and proofs are resolved.

The separate `distribution:archives:report` command creates real npm source
archives exclusively in disposable temporary directories, offline and with
all lifecycle scripts disabled. It validates archive tar paths and checksums,
refuses links/traversal/case collisions, compares real included file bytes
against source and npm's reported inventory and integrity, then destroys the
temporary archives. Its candidate receipt is
`evidence/t12-archive-candidate.json`. This does **not** build artifacts,
install a consumer, prove native/third-party notice completeness, or authorize
release. The previous dry-run report remains independently useful. This is a comparison to the **current isolated source worktree**; since ESsemble's umbrella worktree is intentionally modified, its successful byte comparison does not establish equivalence to an unmodified Git commit. The receipt records the umbrella Git HEAD and dirty/clean state separately. It also checks actual archive entry-point availability, with missing declared paths listed per package; the current source-only inventory has 12 component packages with missing main/types/exports paths and two with no entry route declared. This is expected for some no-script prebuild snapshots but is a hard hold on claiming those archive copies are ready-to-install canonical distributions.

The current T12 inventory finds five independently owned GPL-3.0-or-later
root `LICENSE` files that reference the full terms without embedding them:
ESENV, ESPATH, ESFS, ESHASH and ESLOG. An npm package containing that short
file is **not** evidence that the package contains the complete text.
Any replacement/additional text belongs to the independent component owner,
with exact downstream package verification and review; do not silently
change licenses or version pins from the umbrella.

The umbrella also has no root license and has `private: true`. ESTC,
ESHTTP and VectorIPC have private npm metadata at their respective source
pins. ESABI, ESDB and COMTool have non-npm distribution routes, which require
owner-specific install/package inventories and license notices rather than an
invented npm failure. ESOBF remains an unavailable preview/workspace source.
A separately approved license selection, combined GPL/MIT redistribution
review, native and third-party notice audit, independently installed fresh
package smoke, CI/release identity proof, and explicit publication approval
remain outstanding. See the T12 execution ledger and JSON receipt for exact
component-by-component status.
