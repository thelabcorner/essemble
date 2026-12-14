import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import {
  classifyLicense, inspectPackageFiles, auditComponent, auditDistribution, resolveAuditOutput, writeAuditReport
} from "../scripts/audit-distribution.mjs";

const MIT = `MIT License

Copyright (c) 2026 Test Fixture

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;
const GPL_NOTICE = "SPDX-License-Identifier: GPL-3.0-or-later\nFull license at https://www.gnu.org/licenses/gpl-3.0.txt";
const FALSE_GPL = [
  "GNU GENERAL PUBLIC LICENSE",
  "Version 3, 29 June 2007",
  "TERMS AND CONDITIONS",
  "A".repeat(26000),
  "END OF TERMS AND CONDITIONS"
].join("\n");

async function inTemp(run) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "essemble-t12-fixture-"));
  try { await run(root); } finally { await fs.rm(root, { recursive: true, force: true }); }
}
async function put(root, file, body) {
  const at = path.join(root, file);
  await fs.mkdir(path.dirname(at), { recursive: true });
  await fs.writeFile(at, body);
}

test("V16: full MIT declaration, missing terms, short GPL notice, and declared mismatch distinguish gates", () => {
  const full = classifyLicense(MIT, "MIT");
  assert.equal(full.kind, "MIT");
  assert.equal(full.fullText, true);
  assert.equal(full.matchesDeclaration, true);
  const wrong = classifyLicense(MIT, "GPL-3.0-or-later");
  assert.equal(wrong.matchesDeclaration, false);
  const short = classifyLicense(GPL_NOTICE, "GPL-3.0-or-later");
  assert.equal(short.kind, "GPL-3.0-or-later");
  assert.equal(short.abbreviated, true);
  assert.equal(short.fullText, false);
  assert.equal(classifyLicense(null).kind, "missing");
});

test("V16: padded GPL banner does not qualify as complete license terms", () => {
  assert.equal(classifyLicense(FALSE_GPL, "GPL-3.0-or-later").fullText, false);
});

test("V17: pack entries reveal missing notices, accidental secrets and traversal", () => {
  const healthy = inspectPackageFiles([{ path: "LICENSE" }, { path: "package.json" },
    { path: "dist/ready.jsx" }], true);
  assert.equal(healthy.fileCount, 3);
  assert.equal(healthy.containsLicense, true);
  assert.equal(healthy.missingRootLicenseFromPackage, false);
  assert.deepEqual(healthy.suspicious, []);
  const unsafe = inspectPackageFiles([{ path: "package.json" }, { path: ".env.local" },
    { path: "keys/client.pem" }], true);
  assert.equal(unsafe.missingRootLicenseFromPackage, true);
  assert.deepEqual(unsafe.suspicious, [".env.local", "keys/client.pem"]);
  assert.throws(() => inspectPackageFiles([{ path: "../escape" }], true), /Invalid package entry/);
  assert.throws(() => inspectPackageFiles([{ path: "a\\b" }], true), /Invalid package entry/);
  assert.throws(() => inspectPackageFiles([{ path: "C:/private.env" }], true), /Invalid package entry/);
  const extra = inspectPackageFiles([{ path: ".ssh/id_ed25519" },
    { path: "security/service-account.json" }, { path: ".aws/credentials" }], false);
  assert.deepEqual(extra.suspicious, [".ssh/id_ed25519", "security/service-account.json", ".aws/credentials"]);
});

test("V16: workspace package candidate remains non-authoritative and reports insufficient notice", async () => {
  await inTemp(async (root) => {
    await put(root, "components/fixture/LICENSE", GPL_NOTICE);
    await put(root, "components/fixture/package.json",
      JSON.stringify({ name: "fixture", version: "0.1.0", license: "GPL-3.0-or-later",
        private: true, dependencies: { helper: "file:../helper" },
        devDependencies: { localTest: "file:../test" } }));
    const result = await auditComponent(root, "fixture", { sourceType: "workspace" });
    assert.equal(result.license.abbreviated, true);
    assert.ok(result.holds.includes("full-license-text-unavailable"));
    assert.ok(result.reviews.includes("private-package-distribution-policy"));
    assert.ok(result.holds.includes("runtime-local-file-dependency"));
    assert.ok(result.reviews.includes("dev-local-file-dependency-requires-clean-build-review"));
    assert.ok(result.reviews.includes("workspace-only-source-not-a-distributable-git-pin"));
  });
});

test("V16/V17: candidate inventory retains missing source, root license and publication holds", async () => {
  await inTemp(async (root) => {
    await put(root, "essemble.lock.json", JSON.stringify({
      schemaVersion: 2,
      components: { here: { sourceType: "workspace" }, missing: { sourceType: "workspace" } }
    }));
    await put(root, "package.json", JSON.stringify({ name: "essemble", version: "0.2.0", private: true }));
    await put(root, "components/here/LICENSE", MIT);
    await put(root, "components/here/package.json",
      JSON.stringify({ name: "here", version: "0.1.0", license: "MIT" }));
    const report = await auditDistribution(root);
    assert.equal(report.authority, "candidate-only");
    assert.equal(report.releaseAccepted, false);
    assert.equal(report.summary.components, 2);
    assert.equal(report.summary.fullLicense, 1);
    assert.equal(report.summary.unavailable, 1);
    assert.equal(report.umbrella.license.kind, "missing");
    assert.ok(report.outstanding.includes("authorized-release"));
  });
});

test("V17: actual npm dry-run inventory never executes lifecycle scripts or writes an archive", async () => {
  await inTemp(async (root) => {
    await put(root, "essemble.lock.json",
      JSON.stringify({ schemaVersion: 2, components: { here: { sourceType: "workspace" } } }));
    await put(root, "package.json", JSON.stringify({
      name: "essemble-t12-root-fixture", version: "0.0.1", private: true,
      scripts: { prepack: 'node -e "require(\"fs\").writeFileSync(\"should-not-run\", \"bad\")"' },
      files: ["index.js"]
    }));
    await put(root, "index.js", "export default 1;");
    await put(root, "components/here/LICENSE", MIT);
    await put(root, "components/here/index.js", "module.exports = 1;");
    await put(root, "components/here/package.json", JSON.stringify({
      name: "essemble-t12-member-fixture", version: "0.0.1", license: "MIT",
      scripts: { prepack: 'node -e "require(\"fs\").writeFileSync(\"should-not-run\", \"bad\")"' },
      files: ["index.js"]
    }));
    const report = await auditDistribution(root, { pack: true });
    assert.ok(report.umbrella.pack.fileCount > 0, report.umbrella.pack.error);
    assert.equal(report.umbrella.pack.containsLicense, false);
    assert.equal(report.components[0].package.pack.containsLicense, true);
    assert.equal(report.components[0].package.pack.suspicious.length, 0);
    await assert.rejects(fs.stat(path.join(root, "should-not-run")), { code: "ENOENT" });
    await assert.rejects(fs.stat(path.join(root, "components/here/should-not-run")), { code: "ENOENT" });
    await assert.rejects(fs.stat(path.join(root, "essemble-t12-root-fixture-0.0.1.tgz")), { code: "ENOENT" });
  });
});

test("V17: report destinations cannot overwrite source, lock, git internals or arbitrary files", () => {
  const root = path.join(os.tmpdir(), "t12-report-root");
  assert.equal(resolveAuditOutput(root, "evidence/t12-distribution-candidate.json"),
    path.join(root, "evidence", "t12-distribution-candidate.json"));
  for (const file of ["../outside.json", "README.md", "src/cli.mjs",
    "evidence/../../package.json", "evidence/other.json", ".git/config",
    "evidence/subdir/t12-output.json"]) {
    assert.throws(() => resolveAuditOutput(root, file), /candidate JSON report/);
  }
});

test("V17: report replacement is repeatable, atomic and cannot follow destination symlinks", async () => {
  await inTemp(async (root) => {
    await writeAuditReport(root, "evidence/t12-report.json", { stage: 1 });
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(root, "evidence/t12-report.json"))), { stage: 1 });
    await writeAuditReport(root, "evidence/t12-report.json", { stage: 2 });
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(root, "evidence/t12-report.json"))), { stage: 2 });
    const outside = path.join(root, "external.json");
    await fs.writeFile(outside, "protected");
    const symlink = path.join(root, "evidence/t12-symlink.json");
    let symlinkCreated = false;
    try {
      await fs.symlink(outside, symlink, "file");
      symlinkCreated = true;
    } catch (error) {
      if (!["EPERM", "EACCES", "ENOSYS"].includes(error?.code)) throw error;
    }
    if (symlinkCreated) {
      await assert.rejects(
        writeAuditReport(root, "evidence/t12-symlink.json", { mustNotWrite: true }),
        /not a regular candidate JSON file/
      );
      assert.equal(await fs.readFile(outside, "utf8"), "protected");
    }
    await assert.rejects(writeAuditReport(root, "README.md", {}), /candidate JSON report/);
    const files = await fs.readdir(path.join(root, "evidence"));
    assert.deepEqual(files.filter((name) => name.endsWith(".tmp")), []);
  });
});

test("V16: a matching Git HEAD does not bless dirty or untracked package bytes", async () => {
  await inTemp(async (root) => {
    const dir = path.join(root, "components/fixture");
    await fs.mkdir(dir, { recursive: true });
    const git = (...args) => execFileSync("git", args, {
      cwd: dir, encoding: "utf8", timeout: 10000, windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" }
    }).trim();
    git("init", "--quiet");
    await put(root, "components/fixture/LICENSE", MIT);
    await put(root, "components/fixture/package.json",
      JSON.stringify({ name: "fixture", version: "0.1.0", license: "MIT" }));
    git("add", "LICENSE", "package.json");
    git("-c", "user.name=T12 Test", "-c", "user.email=t12@example.invalid",
      "commit", "--quiet", "-m", "fixture");
    const revision = git("rev-parse", "HEAD");
    const lock = { sourceType: "git", revision };
    const clean = await auditComponent(root, "fixture", lock);
    assert.equal(clean.worktreeClean, true);
    assert.equal(clean.license.fullText, true);
    await fs.appendFile(path.join(dir, "LICENSE"), "\nmodified after pin\n");
    const dirty = await auditComponent(root, "fixture", lock);
    assert.equal(dirty.checkout, revision);
    assert.equal(dirty.worktreeClean, false);
    assert.ok(dirty.holds.includes("component-checkout-dirty"));
    assert.equal(dirty.license, null);
    await fs.writeFile(path.join(dir, "LICENSE"), MIT);
    await put(root, "components/fixture/untracked.js", "fake package input");
    const untracked = await auditComponent(root, "fixture", lock);
    assert.ok(untracked.holds.includes("component-checkout-dirty"));
  });
});

test("V16: partial MIT, GPLv2 and mixed-license text never certify GPLv3/MIT completeness", () => {
  const partialMit = 'MIT License\nPermission is hereby granted, free of charge\nTHE SOFTWARE IS PROVIDED "AS IS"';
  assert.equal(classifyLicense(partialMit, "MIT").kind, "unknown");
  assert.equal(classifyLicense(partialMit, "MIT").fullText, false);
  assert.equal(classifyLicense(partialMit, "MIT").matchesDeclaration, false);
  const gplV2 = "GNU GENERAL PUBLIC LICENSE\nVersion 2, June 1991\n" + "X".repeat(28000);
  assert.equal(classifyLicense(gplV2, "GPL-3.0-or-later").kind, "unknown");
  assert.equal(classifyLicense(gplV2, "GPL-3.0-or-later").fullText, false);
  const mixed = MIT + "\nSPDX-License-Identifier: GPL-3.0-or-later";
  assert.equal(classifyLicense(mixed, "MIT").kind, "unknown");
  assert.equal(classifyLicense(mixed, "MIT").fullText, false);
});

test("V16/V17: a clean nested checkout is not an indexed Gitlink until explicitly staged", async () => {
  await inTemp(async (root) => {
    const child = path.join(root, "components/fixture");
    await fs.mkdir(child, { recursive: true });
    const gitAt = (cwd, ...args) => execFileSync("git", args, {
      cwd, encoding: "utf8", timeout: 10000, windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GIT_TERMINAL_PROMPT: "0" }
    }).trim();
    gitAt(root, "init", "--quiet");
    gitAt(child, "init", "--quiet");
    await put(root, "components/fixture/LICENSE", MIT);
    await put(root, "components/fixture/package.json",
      JSON.stringify({ name: "fixture", version: "0.1.0", license: "MIT" }));
    gitAt(child, "add", "LICENSE", "package.json");
    gitAt(child, "-c", "user.name=T12 Test", "-c", "user.email=t12@example.invalid",
      "commit", "--quiet", "-m", "fixture");
    const revision = gitAt(child, "rev-parse", "HEAD");
    await put(root, "package.json", JSON.stringify({ name: "essemble", version: "0.2.0", private: true }));
    await put(root, "essemble.lock.json", JSON.stringify({
      schemaVersion: 2, components: { fixture: { sourceType: "git", revision } }
    }));
    const candidate = await auditDistribution(root);
    assert.equal(candidate.summary.verifiedGitPins, 1);
    assert.equal(candidate.summary.cleanGitPins, 1);
    assert.equal(candidate.summary.matchingIndexedGitlinks, 0);
    assert.deepEqual(candidate.summary.gitCheckoutsNotIndexed, ["fixture"]);
    assert.ok(candidate.components[0].reviews.includes("source-checkout-not-indexed-as-gitlink"));
    gitAt(root, "add", "components/fixture");
    const indexed = await auditDistribution(root);
    assert.equal(indexed.summary.matchingIndexedGitlinks, 1);
    assert.deepEqual(indexed.summary.gitCheckoutsNotIndexed, []);
    assert.equal(indexed.components[0].parentGitlinkRevision, revision);
  });
});
