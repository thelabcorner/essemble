# ESsemble 0.2.1

Patch release: integrity and concurrent first-use cache hardening. No runtime algorithms, library versions, native payloads, or toolchain pins change.

- Cache keys are validated before filesystem access. Existing cache objects must be regular files of the expected length and SHA-256; a pre-planted cache directory junction is rejected. Complete validated objects are published via exclusive hard links from same-directory temporary files. Competing writers validate the winner instead of truncating or replacing it. Requires a filesystem supporting hard links; no unsafe fallback on incompatible filesystems. This is not a general hostile-filesystem sandbox or crash-durability guarantee.
- Release discovery checks published asset byte count, GitHub-provided digest when available, requested tag, and root library version, repository, and commit provenance. GITHUB_TOKEN is scoped to the GitHub API origin, not arbitrary manifest download URLs. Historical assets without a GitHub digest still use computed SHA-256 and root provenance.
- Regression coverage: 32 concurrent cache writers with a continuous reader, corrupt object and size mismatch rejection, validated fallback copy, directory-junction rejection, invalid cache keys, synthetic release metadata and credential-scoping checks. All 15 manifest variants across the 14 locked release libraries were also rediscovered and compared to the original lock.

The portable package release gate builds all 14 runtime libraries from a fresh consumer cache and checks byte-identical rebuild, order independence, and tamper rejection. Runtime bundle identity is unchanged from the live-certified v0.2.0 distribution. The package remains private in npm metadata; no npm registry publication or license grant is made.
