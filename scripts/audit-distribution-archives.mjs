#!/usr/bin/env node
/**
 * T12/V17 candidate-only archive inspection.
 *
 * Reads the real npm archive, does not run package scripts, does not extract
 * links, does not install or publish. Compares the packed bytes with the
 * verified source checkout and with npm's independent file inventory.
 */
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { gunzipSync } from "node:zlib";
import {
  auditDistribution, inspectPackageFiles, writeAuditReport
} from "./audit-distribution.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const MAX_ARCHIVE_BYTES = 64 * 1024 * 1024;
const MAX_UNPACKED_BYTES = 128 * 1024 * 1024;
const MAX_FILES = 15000;

function octal(buffer, start, length) {
  const text = buffer.toString("ascii", start, start + length).replace(/\0.*$/, "").trim();
  if (!/^[0-7]+$/.test(text)) throw new Error("Invalid tar numeric header");
  const number = parseInt(text, 8);
  if (!Number.isSafeInteger(number)) throw new Error("Tar numeric header exceeds safe integer");
  return number;
}

function tarString(buffer, start, length) {
  const value = buffer.toString("utf8", start, start + length);
  return value.split("\0", 1)[0];
}

function verifyHeader(header) {
  if (tarString(header, 257, 6) !== "ustar") throw new Error("Unsupported or malformed tar header");
  const expected = octal(header, 148, 8);
  let actual = 0;
  for (let i = 0; i < 512; i++) actual += i >= 148 && i < 156 ? 32 : header[i];
  if (actual !== expected) throw new Error("Tar header checksum mismatch");
}

function paxFields(bytes) {
  const values = Object.create(null);
  let offset = 0;
  while (offset < bytes.length) {
    const space = bytes.indexOf(32, offset);
    if (space < 0 || space - offset > 12) throw new Error("Malformed PAX record length");
    const rawLength = bytes.subarray(offset, space).toString("ascii");
    if (!/^[1-9][0-9]*$/.test(rawLength)) throw new Error("Malformed PAX record length");
    const length = Number(rawLength);
    if (!Number.isSafeInteger(length) || length <= space - offset + 2 ||
        offset + length > bytes.length || bytes[offset + length - 1] !== 10) {
      throw new Error("Malformed PAX record");
    }
    const pair = bytes.subarray(space + 1, offset + length - 1).toString("utf8");
    const equal = pair.indexOf("=");
    if (equal <= 0) throw new Error("Malformed PAX key");
    const key = pair.slice(0, equal);
    if (key !== "path" && key !== "mtime" && key !== "atime" && key !== "ctime") {
      throw new Error("Unsupported PAX metadata: " + key);
    }
    if (Object.hasOwn(values, key)) throw new Error("Duplicate PAX metadata: " + key);
    values[key] = pair.slice(equal + 1);
    offset += length;
  }
  return values;
}

function safePath(value) {
  if (typeof value !== "string" || !value.startsWith("package/")) {
    throw new Error("Tar entry outside package/ root");
  }
  const relative = value.slice("package/".length);
  inspectPackageFiles([{ path: relative }], false);
  if (relative.length > 4096 || relative.split("/").some((part) =>
    part === "." || /[:*?"<>|]/.test(part) || /[. ]$/.test(part) ||
    /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?$/i.test(part))) {
    throw new Error("Invalid portable tar path segment");
  }
  return relative;
}

/**
 * Inspects compressed tar bytes without writing or extracting anything.
 * Every regular entry must be under package/; links, devices, PAX size
 * overrides, duplicate/case-colliding names and corrupt checksums fail closed.
 */
export function inspectNpmTarball(archive) {
  if (!Buffer.isBuffer(archive) || archive.length === 0 ||
      archive.length > MAX_ARCHIVE_BYTES) throw new Error("Archive exceeds bounded input limit");
  const payload = gunzipSync(archive, { maxOutputLength: MAX_UNPACKED_BYTES });
  const files = new Map();
  const seen = new Set();
  let position = 0;
  let pendingPax = null;
  let ended = false;
  while (position + 512 <= payload.length) {
    const header = payload.subarray(position, position + 512);
    if (header.every((byte) => byte === 0)) {
      if (!payload.subarray(position).every((byte) => byte === 0)) {
        throw new Error("Nonzero tar bytes after end marker");
      }
      ended = true;
      break;
    }
    verifyHeader(header);
    const length = octal(header, 124, 12);
    const total = 512 + Math.ceil(length / 512) * 512;
    if (position + total > payload.length) throw new Error("Truncated tar entry");
    const contents = payload.subarray(position + 512, position + 512 + length);
    const type = header[156];
    const name = tarString(header, 0, 100);
    const prefix = tarString(header, 345, 155);
    let filename = prefix ? prefix + "/" + name : name;
    position += total;
    if (type === 120) {
      if (pendingPax) throw new Error("Multiple consecutive PAX headers");
      pendingPax = paxFields(contents);
      continue;
    }
    if (pendingPax?.path !== undefined) filename = pendingPax.path;
    pendingPax = null;
    if (type === 53) {
      const normalized = filename.replace(/\/+$/, "");
      safePath(normalized + "/.directory");
      continue;
    }
    if (type !== 48 && type !== 0) {
      throw new Error("Unsupported tar member type (link/device/extension)");
    }
    const relative = safePath(filename);
    const key = relative.normalize("NFC").toLowerCase();
    if (seen.has(key)) throw new Error("Duplicate or case-colliding tar path: " + relative);
    seen.add(key);
    if (files.size >= MAX_FILES) throw new Error("Tar file-count limit exceeded");
    files.set(relative, {
      bytes: Buffer.from(contents), size: length, sha256: sha256(contents)
    });
  }
  if (!ended || pendingPax) throw new Error("Missing tar terminator or dangling PAX header");
  return { files, archiveSha256: sha256(archive), uncompressedBytes: payload.length };
}

function npmCommand() {
  if (process.platform !== "win32") return { command: "npm", prefix: [] };
  const cli = path.join(path.dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js");
  return { command: process.execPath, prefix: [cli] };
}

function umbrellaGitIdentity(directory) {
  const options = { cwd: directory, encoding: "utf8", timeout: 12000, windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } };
  try {
    const head = execFileSync("git", ["rev-parse", "HEAD"], options).trim();
    const state = execFileSync("git", [
      "status", "--porcelain=v1", "--untracked-files=all", "--ignore-submodules=all"
    ], options).trim();
    return { head, worktreeClean: state === "", equivalenceBasis:
      state === "" ? "checked-out-worktree-bytes-clean" : "modified-isolated-worktree-bytes" };
  } catch {
    return { head: null, worktreeClean: null, equivalenceBasis: "git-identity-unavailable" };
  }
}

async function sourceFileWithin(directory, filename) {
  const absolute = path.resolve(directory, ...filename.split("/"));
  const sourceRoot = await fs.realpath(directory);
  const real = await fs.realpath(absolute);
  if (!real.startsWith(sourceRoot + path.sep)) {
    throw new Error("Package file escapes source root: " + filename);
  }
  const stat = await fs.lstat(absolute);
  if (!stat.isFile() || stat.isSymbolicLink()) {
    throw new Error("Package file not a regular source file: " + filename);
  }
  return await fs.readFile(real);
}

export function inspectDeclaredEntrypoints(pkg, packedPaths) {
  const missing = [];
  const indeterminate = [];
  let declared = 0;
  const inspect = (label, target) => {
    if (typeof target !== "string") return;
    declared++;
    const normalized = target.startsWith("./") ? target.slice(2) : target;
    if (!normalized || normalized === "." || /[*\\]/.test(normalized) ||
        normalized.startsWith("/") || normalized.split("/").some((part) => part === ".." || part === ".")) {
      indeterminate.push(label + ":" + target);
    } else if (!packedPaths.has(normalized)) {
      missing.push(label + ":" + normalized);
    }
  };
  for (const field of ["main", "module", "types", "typings"]) inspect(field, pkg[field]);
  if (typeof pkg.bin === "string") inspect("bin", pkg.bin);
  else if (pkg.bin && typeof pkg.bin === "object" && !Array.isArray(pkg.bin)) {
    for (const key of Object.keys(pkg.bin).sort()) inspect("bin." + key, pkg.bin[key]);
  }
  const exportsWalk = (value, field) => {
    if (typeof value === "string") inspect(field, value);
    else if (Array.isArray(value)) value.forEach((item, i) => exportsWalk(item, field + "[" + i + "]"));
    else if (value && typeof value === "object") {
      for (const key of Object.keys(value).sort()) exportsWalk(value[key], field + "." + key);
    }
  };
  if (Object.hasOwn(pkg, "exports")) exportsWalk(pkg.exports, "exports");
  return {
    declaredEntrypoints: declared,
    missingDeclaredEntrypoints: [...new Set(missing)].sort(),
    indeterminateEntrypoints: [...new Set(indeterminate)].sort(),
    entrypointInspectionStatus: declared === 0 ? "none-declared" :
      missing.length ? "missing" : indeterminate.length ? "indeterminate" : "present",
    entrypointsComplete: declared > 0 && missing.length === 0 && indeterminate.length === 0
  };
}

export async function checkPackAgainstSource(directory, metadata, archiveBytes) {
  const { files, archiveSha256, uncompressedBytes } = inspectNpmTarball(archiveBytes);
  const problems = [];
  if (!Array.isArray(metadata?.files)) throw new Error("npm pack omitted file inventory");
  const reported = inspectPackageFiles(metadata.files, false);
  if (reported.suspicious.length) problems.push("sensitive-package-paths");
  if (!reported.containsPackageJson) problems.push("package-json-omitted");
  const reportedNames = metadata.files.map((entry) => entry.path).sort();
  const archiveNames = [...files.keys()].sort();
  if (reportedNames.length !== files.size ||
      reportedNames.some((name, i) => name !== archiveNames[i])) {
    problems.push("npm-metadata-versus-archive-paths");
  }
  if (Number.isSafeInteger(metadata.size) && metadata.size !== archiveBytes.length) {
    problems.push("npm-metadata-versus-archive-size");
  }
  if (metadata.shasum && metadata.shasum !== createHash("sha1").update(archiveBytes).digest("hex")) {
    problems.push("npm-metadata-versus-archive-shasum");
  }
  if (metadata.integrity && metadata.integrity !==
      "sha512-" + createHash("sha512").update(archiveBytes).digest("base64")) {
    problems.push("npm-metadata-versus-archive-integrity");
  }
  const digestRows = [];
  let contentBytes = 0;
  for (const [filename, entry] of [...files].sort(([a], [b]) => a.localeCompare(b, "en"))) {
    contentBytes += entry.size;
    const declared = metadata.files.find((item) => item.path === filename);
    if (declared && Number.isSafeInteger(declared.size) && declared.size !== entry.size) {
      problems.push("npm-metadata-versus-content-size:" + filename);
    }
    try {
      const source = await sourceFileWithin(directory, filename);
      if (sha256(source) !== entry.sha256) problems.push("packed-content-differs-from-source:" + filename);
    } catch (error) {
      problems.push("source-file-unverifiable:" + filename + ":" + String(error.message).slice(0, 100));
    }
    digestRows.push([filename, entry.size, entry.sha256]);
  }
  if (Number.isSafeInteger(metadata.unpackedSize) && metadata.unpackedSize !== contentBytes) {
    problems.push("npm-metadata-versus-unpacked-size");
  }
  const licenseSource = await fs.readFile(path.join(directory, "LICENSE")).catch((error) => {
    if (error?.code === "ENOENT") return null;
    throw error;
  });
  const licenseInArchive = files.get("LICENSE");
  if (licenseSource && (!licenseInArchive || licenseInArchive.sha256 !== sha256(licenseSource))) {
    problems.push("root-license-absent-or-bytes-differ");
  }
  const sourcePackage = JSON.parse(await fs.readFile(path.join(directory, "package.json"), "utf8"));
  const packedPackage = files.get("package.json");
  let packedManifest = null;
  if (packedPackage) {
    try {
      const parsed = JSON.parse(packedPackage.bytes.toString("utf8"));
      packedManifest = parsed;
      for (const field of ["name", "version", "license", "private"]) {
        if ((parsed[field] ?? null) !== (sourcePackage[field] ?? null)) {
          problems.push("package-identity-differs:" + field);
        }
      }
    } catch { problems.push("malformed-packed-package-json"); }
  }
  const entrypointState = packedManifest ?
    inspectDeclaredEntrypoints(packedManifest, new Set(files.keys())) :
    { declaredEntrypoints: 0, missingDeclaredEntrypoints: [],
      indeterminateEntrypoints: ["packed-package-json-unavailable"], entrypointsComplete: false };
  return {
    name: sourcePackage.name || null,
    version: sourcePackage.version || null,
    sourcePackageSha256: sha256(await fs.readFile(path.join(directory, "package.json"))),
    archiveSha256, archiveBytes: archiveBytes.length, uncompressedBytes,
    actualFiles: files.size,
    entriesSha256: sha256(JSON.stringify(digestRows)),
    licenseSha256: licenseInArchive?.sha256 || null,
    ...entrypointState,
    issues: [...new Set(problems)].sort(),
    verifiedSourceBytes: problems.length === 0
  };
}

export async function verifySourceArchive(directory) {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "essemble-t12-archive-"));
  try {
    const { command, prefix } = npmCommand();
    const cache = path.join(temp, "npm-cache");
    const output = execFileSync(command, [
      ...prefix, "pack", "--ignore-scripts", "--offline", "--json",
      "--pack-destination", temp, "--cache", cache
    ], {
      cwd: directory, encoding: "utf8", timeout: 120000,
      maxBuffer: 8 * 1024 * 1024, windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, npm_config_cache: cache,
        npm_config_ignore_scripts: "true", npm_config_offline: "true",
        npm_config_update_notifier: "false", npm_config_audit: "false",
        npm_config_fund: "false" }
    });
    const parsed = JSON.parse(output);
    if (!Array.isArray(parsed) || parsed.length !== 1) throw new Error("Invalid npm pack result");
    const entry = parsed[0];
    if (!/^[a-zA-Z0-9_.@+-]+\.tgz$/.test(entry.filename || "")) {
      throw new Error("Unsafe npm archive filename");
    }
    const filepath = path.join(temp, entry.filename);
    const stat = await fs.lstat(filepath);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_ARCHIVE_BYTES) {
      throw new Error("Archive is not a bounded regular file");
    }
    return await checkPackAgainstSource(directory, entry, await fs.readFile(filepath));
  } finally {
    await fs.rm(temp, { recursive: true, force: true });
  }
}

export async function auditArchiveCandidates(root = ROOT) {
  const baseline = await auditDistribution(root);
  const packages = [];
  const umbrella = { id: "essemble", status: "candidate",
    git: umbrellaGitIdentity(root),
    ...await verifySourceArchive(root) };
  for (const component of baseline.components) {
    if (!component.package) continue;
    if (component.sourceType !== "git" || component.checkout !== component.revision ||
        component.worktreeClean !== true) {
      packages.push({ id: component.id, status: "skipped-unverified-source",
        issues: ["source-pin-not-qualified"] });
      continue;
    }
    try {
      packages.push({ id: component.id, status: "candidate",
        ...await verifySourceArchive(path.join(root, "components", component.id)),
        parentGitlinkRevision: component.parentGitlinkRevision || null });
    } catch (error) {
      packages.push({ id: component.id, status: "archive-inspection-failed",
        issues: [String(error?.message || error).slice(0, 280)] });
    }
  }
  const inspected = packages.filter((item) => item.status === "candidate");
  return {
    schemaVersion: 1, authority: "candidate-only",
    mode: "npm-real-archive-no-scripts-no-install",
    equivalenceScope: "packed-archive-versus-current-source-worktree-bytes-only",
    sourceLockSha256: baseline.sourceLockSha256,
    umbrella,
    summary: {
      componentNpmCandidates: baseline.summary.npmPackages,
      inspectedComponentArchives: inspected.length,
      sourceIdenticalComponentArchives: inspected.filter((p) => p.verifiedSourceBytes).length,
      failedOrSkippedComponentArchives: packages.length - inspected.filter((p) => p.verifiedSourceBytes).length,
      umbrellaSourceIdentical: umbrella.verifiedSourceBytes,
      componentPackagesWithMissingEntrypoints: inspected.filter((p) =>
        p.missingDeclaredEntrypoints?.length > 0).map((p) => p.id),
      componentPackagesWithIndeterminateEntrypoints: inspected.filter((p) =>
        p.indeterminateEntrypoints?.length > 0).map((p) => p.id),
      componentPackagesWithoutDeclaredEntrypoints: inspected.filter((p) =>
        p.entrypointInspectionStatus === "none-declared").map((p) => p.id)
    },
    packages,
    holds: [
      "prebuild-source-only-does-not-prove-canonical-output",
      "declared-entrypoint-availability-not-canonical-build-qualified",
      "legal-license-notice-and-private-policy-owner-decisions",
      "native-third-party-redistribution-review",
      "independent-installed-consumer-and-owner-review",
      "authorized-release"
    ],
    releaseAccepted: false
  };
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length && !(args.length === 2 && args[0] === "--out")) {
    throw new Error("Supported options: --out evidence/t12-archive-candidate.json");
  }
  const report = await auditArchiveCandidates(ROOT);
  if (args.length) await writeAuditReport(ROOT, args[1], report);
  console.log(JSON.stringify(report.summary, null, 2));
  if (!report.umbrella.verifiedSourceBytes ||
      report.summary.failedOrSkippedComponentArchives > 0) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => { console.error(error.stack || error.message); process.exitCode = 1; });
}
