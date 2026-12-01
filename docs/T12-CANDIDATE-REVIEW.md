# T12 — candidate packaging and license inventory (V16/V17)

Status: **candidate-only technical audit; distribution HOLD**. Evidence: `evidence/t12-distribution-candidate.json`. This report is for the isolated ESsemble worktree, not the original source tree or a published release. The governing requirements are ES-14 and ES-18; acceptance gates V16 and V17 remain open pending full-text remediation, owner decisions, clean builds, package extraction and independent review.

## Verification boundary

- Source lock SHA-256: `798df6ee3ed463cc5b835a7b42d5de485e5af7a5c06bda5d9262455366b32dcd`.
- All 21 Git-backed candidate checkout HEADs matched the isolated source lock and had clean tracked/untracked working-tree state. **Only 19/21 are parent-index Gitlinks** at the matching revisions; ESENV and ESPATH remain untracked candidate-only nested repositories, not yet integrated/publishable Gitlinks. ESOBF remains preview/workspace-only and absent.
- All 18 npm-bearing component checkouts completed offline `npm pack --dry-run --ignore-scripts --json` with process lifecycle scripts disabled. Each dry-run inventory contains a `LICENSE` filename and `package.json`; no suspicious credential/key paths were flagged by the path rule.
- The ESsemble umbrella dry-run inventory has 44 entries and no `LICENSE` filename. Its `private: true` marker remains unchanged.
- Source snapshots are **prebuild**. The check did not create tarballs, run owner build/release scripts, inspect extracted final contents, inspect every vendored/native third-party license, test live Adobe hosts, or make legal conclusions.
- Supplemental V17 candidate archive audit: `npm run distribution:archives:report` creates **actual npm tarballs only in disposable OS temporary directories**, with `--ignore-scripts --offline`. It independently reads bounded gzip/tar contents without extracting or executing entries; checks path/link/header safety, npm-reported identities and archive size/integrity, complete file-by-file SHA-256 against checked-out source, and included root license bytes. The report is `evidence/t12-archive-candidate.json`. This is not a canonical built release-package audit or independent installed-consumer proof. The ESsemble umbrella worktree contains intentional changes; archive equality proves bytes of that current worktree, **not** byte equality to its Git HEAD or a published release. The archive receipt records umbrella Git HEAD and worktree cleanliness separately; the clean, locked source-pin findings apply to independent component checkouts, not the umbrella. **Entrypoint audit:** 12 of 18 real source archives omit declared main/types/exports paths because these no-script prebuild snapshots do not run canonical component builds; two additional packages (ESENV and VectorIPC) declare no entry-point route assessed by this checker. The receipt lists exact missing paths and treats no declaration as unassessed, not complete. Byte-for-byte source agreement does not imply usable distributable packages.

## Component-by-component checklist

**Legend:** Full = appears to contain the full applicable source license; Short = root GPL declaration links to complete license text but does not embed it. NPM = actual no-script source-checkout dry-run succeeded. Non-npm = requires owner-specific archive/CMake/native package verification. These classifications are structural checks, not a legal opinion.

| Component | Owner license at locked candidate | Package route | Outstanding review |
| --- | --- | --- | --- |
| ESTC | MIT — Full | npm, private | Prerelease/private distribution policy; standalone install |
| ESABI | MIT — Full | Non-npm | CMake/header install content, notices and release identity |
| ESB64 | GPL-3.0-or-later — Full | npm | Built manifest/native asset and redistribution dependencies |
| ESPACK | GPL-3.0-or-later — Full | npm | Linker bundle, ESB64 vendoring and artifact verification |
| ESARR | GPL-3.0-or-later — Full | npm | Canonical build and native contents |
| ESCHARS | GPL-3.0-or-later — Full | npm | Canonical build and native contents |
| ESON | GPL-3.0-or-later — Full | npm | Built artifact/native bundle provenance |
| ESSTR | GPL-3.0-or-later — Full | npm | `file:../esarr` dev-only dependency requires clean-build proof |
| ESHTTP | GPL-3.0-or-later — Full | npm, private | Private package policy and native packaging |
| ESRAND | GPL-3.0-or-later — Full | npm | Canonical artifact and fresh pack equivalence |
| ESUUID | GPL-3.0-or-later — Full | npm | Canonical artifact and fresh pack equivalence |
| ESTIMER | GPL-3.0-or-later — Full | npm | Independent source and future manifest publication |
| ESDB | MIT — Full | Non-npm | Native runtime/SQLite/ZIPVFS dependency and archive notices |
| ESMIN | GPL-3.0-or-later — Full | npm | Executable optimizer artifacts and provenance |
| VectorIPC | MIT — Full | npm, private | Native IPC package and distribution policy |
| COMTool | GPL-3.0-or-later — Full | Non-npm | SDK/installer/native assets, licensing and real consumer evidence |
| ESOBF | Unavailable | No package established | Preview-only; do not claim release readiness |
| ESENV | GPL-3.0-or-later — **Short** | npm | Independent owner must supply full applicable license text in distributable |
| ESPATH | GPL-3.0-or-later — **Short** | npm | Independent owner must supply full applicable license text in distributable |
| ESFS | GPL-3.0-or-later — **Short** | npm | Independent owner must supply full applicable license text in distributable |
| ESHASH | GPL-3.0-or-later — **Short** | npm | Independent owner must supply full applicable license text in distributable |
| ESLOG | GPL-3.0-or-later — **Short** | npm | Independent owner must supply full applicable license text in distributable |

The candidate has 17 GPL-3.0-or-later owner repositories and four MIT owner repositories; five of the 17 GPL files are abbreviated. A short `LICENSE` file is not upgraded into full text simply by being present in `npm pack`.

## Proposed release policy — pending independent owner/legal decision

1. **Do not pick a license for ESsemble.** The umbrella currently has no root license and a private npm package marker; an owner must decide whether and how it may be distributed. Never infer open-source permission from GitHub visibility.
2. **Keep owner license terms unchanged.** Each affected owner should review source license/notice content and independently add complete terms where applicable. This is a notice-completeness remediation candidate, not a blanket change of GPL/MIT grants. Rebuild and inspect the exact resulting package.
3. **Treat mixed GPL/MIT, native/third-party dependencies, and separately installed components as a combined redistribution review.** A GPL-licensed component does not automatically relicense unrelated MIT components; bundling/linkage and actual delivered artifact contents determine which obligations require review. Secure informed owner/legal approval instead of declaring a universal answer here.
4. **Private flags and source-only tooling are explicit policy gates.** ESTC, ESHTTP, VectorIPC and ESsemble need separate npm distribution decisions. ESABI/ESDB/COMTool are non-npm, not automatically non-distributable. ESOBF stays unavailable until an actual approved source and artifact route exists.
5. **Promote only verified output.** For V17, run normal canonical owner build/release gates in clean, separately installed environments; inspect actual archive/extracted file bytes, full notices, third-party native license closures, exact version/tag/source/artifact digests, permitted target/OS, and an independent consumer smoke. Then have an independent reviewer adjudicate the gate. Do not publish without separate T18 authorization.

## Repeatable commands (isolated worktree only)

```bash
npm run distribution:audit:report
npm run distribution:archives:report
node --test tests/distribution-audit.test.mjs
node --test tests/distribution-archives.test.mjs
npm run verify
node scripts/audit-distribution.mjs --pack --strict
```

The last command is **expected to exit 2** while explicit owner/legal/release gates remain; this is truthful HOLD, not a regression-suite failure. The report is intentionally not wired into the ordinary `verify` command as a false green release gate.

No original component sources, checkout pins, published assets, user Git commits or Adobe applications are modified by this audit.
