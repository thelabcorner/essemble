# ESsemble 0.2.2

Dependency-lock synchronization patch. The framework now ships the ESDB v0.2.2 source revision, ESRAND's CI-certified portable maintainer tooling, and the COMTool source revision published as v0.1.9. ESRAND's runtime remains v0.2.0, and every runtime manifest and native payload remains unchanged. ESTC remains on the existing v0.2.1 prerelease channel. ESDB is a separately built native component, not part of the fourteen-library composed runtime.

The portable gate now compares the installed archive's entire lock and catalog against the audited source, and records the exact lock hash and Git source pins in release evidence. The clean consumer build checks the complete runtime, deterministic rebuild and input permutation, and tamper rejection. No public npm publication or license grant is made. The existing hard-link-compatible filesystem requirement remains.
