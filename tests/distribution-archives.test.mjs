import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { gzipSync, gunzipSync } from "node:zlib";
import { execFileSync } from "node:child_process";
import {
  inspectNpmTarball, checkPackAgainstSource, verifySourceArchive, auditArchiveCandidates,
  inspectDeclaredEntrypoints
} from "../scripts/audit-distribution-archives.mjs";

function tarHeader(name, length, type = "0") {
  const result = Buffer.alloc(512);
  result.write(name, 0, 100, "utf8");
  function number(value, offset, width) {
    result.write(value.toString(8).padStart(width - 1, "0") + "\0", offset, width, "ascii");
  }
  number(0o644, 100, 8);
  number(0, 108, 8);
  number(0, 116, 8);
  number(length, 124, 12);
  number(0, 136, 12);
  result.fill(32, 148, 156);
  result.write(type, 156, 1, "ascii");
  result.write("ustar\0", 257, 6, "ascii");
  const sum = [...result].reduce((a, b) => a + b, 0);
  result.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, 8, "ascii");
  return result;
}

function tarball(entries, terminated = true) {
  const all = [];
  for (const { name, body = "", type = "0" } of entries) {
    const bytes = Buffer.from(body);
    all.push(tarHeader(name, bytes.length, type), bytes);
    const pad = (512 - bytes.length % 512) % 512;
    if (pad) all.push(Buffer.alloc(pad));
  }
  if (terminated) all.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(all));
}

async function temp(run) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "essemble-t12-archive-test-"));
  try { await run(dir); } finally { await fs.rm(dir, { recursive: true, force: true }); }
}

test("V17: actual tar contents have independent header checksums and source-equivalent digest identities", async () => {
  const blob = tarball([
    { name: "package/LICENSE", body: "test-terms" },
    { name: "package/index.js", body: "export default 1;\n" },
    { name: "package/package.json", body: '{"name":"fixture","version":"1.0.0"}' }
  ]);
  const inspection = inspectNpmTarball(blob);
  assert.equal(inspection.files.size, 3);
  assert.ok(inspection.files.get("index.js").sha256);
  await temp(async (root) => {
    await fs.writeFile(path.join(root, "LICENSE"), "test-terms");
    await fs.writeFile(path.join(root, "index.js"), "export default 1;\n");
    await fs.writeFile(path.join(root, "package.json"), '{"name":"fixture","version":"1.0.0"}');
    const npmMeta = { size: blob.length, files: [
      { path: "LICENSE", size: 10 }, { path: "index.js", size: 18 },
      { path: "package.json", size: 36 }
    ] };
    const verified = await checkPackAgainstSource(root, npmMeta, blob);
    assert.equal(verified.verifiedSourceBytes, true, JSON.stringify(verified.issues));
    assert.equal(verified.actualFiles, 3);
    const badMetadata = await checkPackAgainstSource(root, {
      ...npmMeta, shasum: "0".repeat(40), integrity: "sha512-invalid", unpackedSize: 0
    }, blob);
    assert.ok(badMetadata.issues.includes("npm-metadata-versus-archive-shasum"));
    assert.ok(badMetadata.issues.includes("npm-metadata-versus-archive-integrity"));
    assert.ok(badMetadata.issues.includes("npm-metadata-versus-unpacked-size"));
    await fs.writeFile(path.join(root, "index.js"), "changed source");
    const drift = await checkPackAgainstSource(root, npmMeta, blob);
    assert.ok(drift.issues.includes("packed-content-differs-from-source:index.js"));
  });
});

test("V17: tar rejects traversal, absolute paths, links, duplicate/case collisions and unsupported extensions", () => {
  for (const member of ["../escape", "package/../outside", "/package/x", "C:/secret"]) {
    assert.throws(() => inspectNpmTarball(tarball([{ name: member, body: "x" }])),
      /outside package|Invalid package entry/);
  }
  for (const type of ["1", "2", "3", "4", "6", "7"]) {
    assert.throws(() => inspectNpmTarball(tarball([{ name: "package/file", body: "", type }])),
      /Unsupported tar member type/);
  }
  assert.throws(() => inspectNpmTarball(tarball([
    { name: "package/a.js", body: "A" }, { name: "package/A.js", body: "B" }
  ])), /Duplicate or case-colliding/);
  for (const member of ["package/./x", "package/x/./y", "package/a./z",
    "package/CON", "package/x:ads", "package/LPT1.txt"]) {
    assert.throws(() => inspectNpmTarball(tarball([{ name: member, body: "x" }])),
      /Invalid portable tar path segment/);
  }
  assert.throws(() => inspectNpmTarball(tarball([
    { name: "package/café.js", body: "A" },
    { name: "package/café.js", body: "B" }
  ])), /Duplicate or case-colliding/);
});

test("V17: tampered header, truncated stream, nonzero trailer, invalid gzip and oversized archive fail closed", () => {
  const valid = tarball([{ name: "package/x", body: "x" }]);
  const raw = gunzipSync(valid);
  raw[0] ^= 0x01;
  assert.throws(() => inspectNpmTarball(gzipSync(raw)), /Tar header checksum mismatch/);
  assert.throws(() => inspectNpmTarball(tarball([{ name: "package/x", body: "x" }], false)),
    /Missing tar terminator/);
  const trailing = gunzipSync(valid);
  trailing[trailing.length - 1] = 1;
  assert.throws(() => inspectNpmTarball(gzipSync(trailing)), /Nonzero tar bytes after end marker/);
  assert.throws(() => inspectNpmTarball(Buffer.from("not a gzip")), /incorrect header|not in gzip|unknown compression/i);
  assert.throws(() => inspectNpmTarball(Buffer.alloc(0)), /bounded input limit/);
});

test("V17: actual npm archive in a disposable directory runs no lifecycle scripts and preserves byte identity", async () => {
  await temp(async (root) => {
    await fs.writeFile(path.join(root, "LICENSE"), "license fixture");
    await fs.writeFile(path.join(root, "index.js"), "export const ok = 1;\n");
    const pkg = {
      name: "essemble-t12-archive-fixture",
      version: "0.1.0",
      private: true,
      scripts: { prepack: 'node -e "require(\\"fs\\").writeFileSync(\\"should-not-run\\",\\"BAD\\")"' },
      files: ["index.js"]
    };
    await fs.writeFile(path.join(root, "package.json"), JSON.stringify(pkg, null, 2) + "\n");
    const receipt = await verifySourceArchive(root);
    assert.equal(receipt.verifiedSourceBytes, true, JSON.stringify(receipt.issues));
    assert.equal(receipt.actualFiles, 3);
    assert.ok(receipt.archiveSha256);
    await assert.rejects(fs.stat(path.join(root, "should-not-run")), { code: "ENOENT" });
    await assert.rejects(fs.stat(path.join(root, pkg.name + "-0.1.0.tgz")), { code: "ENOENT" });
  });
});


test("V17: a dirty umbrella worktree may match packed bytes but cannot claim clean Git provenance", async () => {
  await temp(async (root) => {
    const git = (...args) => execFileSync("git", args, {
      cwd: root, encoding: "utf8", timeout: 12000, windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GIT_TERMINAL_PROMPT: "0" }
    }).trim();
    git("init", "--quiet");
    await fs.writeFile(path.join(root, "package.json"),
      JSON.stringify({ name: "essemble-umbrella-test", version: "0.1.0", private: true,
        files: ["README.md"] }));
    await fs.writeFile(path.join(root, "essemble.lock.json"),
      JSON.stringify({ schemaVersion: 2, components: {} }));
    await fs.writeFile(path.join(root, "README.md"), "baseline\n");
    git("add", "package.json", "essemble.lock.json", "README.md");
    git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
      "commit", "--quiet", "-m", "baseline");
    await fs.writeFile(path.join(root, "README.md"), "modified candidate\n");
    const report = await auditArchiveCandidates(root);
    assert.equal(report.umbrella.verifiedSourceBytes, true);
    assert.equal(report.umbrella.git.worktreeClean, false);
    assert.equal(report.umbrella.git.equivalenceBasis, "modified-isolated-worktree-bytes");
    assert.equal(report.equivalenceScope, "packed-archive-versus-current-source-worktree-bytes-only");
    assert.equal(report.releaseAccepted, false);
  });
});


test("V17: byte-identical source archives explicitly hold missing declared entrypoints", async () => {
  await temp(async (root) => {
    const pkg = JSON.stringify({
      name: "entrypoint-fixture", version: "1.0.0",
      main: "dist/index.mjs",
      types: "dist/index.d.ts",
      exports: { ".": { import: "./dist/index.mjs", types: "./dist/index.d.ts" } },
      bin: { tool: "bin/tool.mjs" }
    });
    await fs.writeFile(path.join(root, "package.json"), pkg);
    const blob = tarball([{ name: "package/package.json", body: pkg }]);
    const checked = await checkPackAgainstSource(root, {
      files: [{ path: "package.json", size: Buffer.byteLength(pkg) }],
      size: blob.length
    }, blob);
    assert.equal(checked.verifiedSourceBytes, true);
    assert.equal(checked.entrypointsComplete, false);
    assert.deepEqual(checked.missingDeclaredEntrypoints, [
      "bin.tool:bin/tool.mjs",
      "exports...import:dist/index.mjs",
      "exports...types:dist/index.d.ts",
      "main:dist/index.mjs",
      "types:dist/index.d.ts"
    ]);
  });
});


test("V17: packages with no declared entry route are unassessed, not certified as complete", () => {
  const result = inspectDeclaredEntrypoints({ name: "native-wrapper", version: "1.0.0" }, new Set(["package.json"]));
  assert.equal(result.declaredEntrypoints, 0);
  assert.equal(result.entrypointsComplete, false);
  assert.equal(result.entrypointInspectionStatus, "none-declared");
});
