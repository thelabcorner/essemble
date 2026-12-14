#!/usr/bin/env node
/**
 * T12 candidate-only distribution inventory. Read-only except an explicitly
 * requested JSON report. Never publishes, builds, installs, or runs package scripts.
 * This is evidence about checked-out inputs, NOT a license-compliance opinion.
 */
import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
import os from "node:os";
import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const exactSha = (value) => /^[a-f0-9]{40}$/.test(value || "");
const permittedId = (id) => /^[a-z][a-z0-9-]*$/.test(id);

export function classifyLicense(text, declared = null) {
  const value = String(text || "");
  const normalized = value.replace(/\s+/g, " ").toUpperCase();
  const mitMarker = /\bMIT License\b/i.test(value);
  const mitClauses = [
    "PERMISSION IS HEREBY GRANTED, FREE OF CHARGE",
    "TO DEAL IN THE SOFTWARE WITHOUT RESTRICTION",
    "TO USE, COPY, MODIFY, MERGE, PUBLISH, DISTRIBUTE, SUBLICENSE, AND/OR SELL",
    "THE ABOVE COPYRIGHT NOTICE AND THIS PERMISSION NOTICE SHALL BE INCLUDED IN ALL",
    'THE SOFTWARE IS PROVIDED "AS IS"',
    "IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM"
  ];
  const fullMit = mitMarker && value.length > 900 &&
    mitClauses.every((clause) => normalized.includes(clause));
  const hasGplMention = /GNU GENERAL PUBLIC LICENSE|GPL-[23]\.0|General Public License, version [23]/i.test(value);
  const hasGplV3 = /GPL-3\.0-or-later|General Public License, version 3(?:\.0)?|Version 3, 29 June 2007/i.test(value);
  const hasGplV2 = /GPL-2\.0-(?:only|or-later)|Version 2, June 1991/i.test(value);
  const mixedOrAmbiguous = (mitMarker && hasGplMention) || (hasGplV2 && hasGplV3);
  // A banner plus padded bytes is not evidence of complete GPL terms.
  const requiredSections = ["0. Definitions.", "5. Conveying Modified Source Versions.",
    "10. Automatic Licensing of Downstream Recipients.",
    "15. Disclaimer of Warranty.", "17. Interpretation of Sections 15 and 16."];
  const fullGpl = !mixedOrAmbiguous && hasGplV3 &&
    /GNU GENERAL PUBLIC LICENSE/i.test(value) &&
    /Version 3, 29 June 2007/i.test(value) &&
    /TERMS AND CONDITIONS/i.test(value) &&
    /END OF TERMS AND CONDITIONS/i.test(value) &&
    /How to Apply These Terms to Your New Programs/i.test(value) &&
    requiredSections.every((section) => value.includes(section)) && value.length > 30000;
  const shortGpl = !mixedOrAmbiguous && hasGplV3 && !fullGpl;
  const mit = !mixedOrAmbiguous && fullMit;
  const kind = mit ? "MIT" : fullGpl || shortGpl ? "GPL-3.0-or-later" : value ? "unknown" : "missing";
  return {
    kind, fullText: mit || fullGpl, abbreviated: shortGpl, bytes: Buffer.byteLength(value),
    sha256: value ? sha256(value) : null,
    declared: declared || null,
    matchesDeclaration: !declared || declared === kind,
    reason: kind === "missing" ? "No root license file" :
      kind === "unknown" ? "Unrecognized license text; owner review required" :
      shortGpl ? "GPL notice references external complete terms; full text not embedded" : null
  };
}

export function inspectPackageFiles(entries, hasRootLicense) {
  if (!Array.isArray(entries)) throw new Error("npm pack did not return a file inventory");
  const names = entries.map((item) => item.path);
  if (names.some((name) => typeof name !== "string" || !name ||
      /^([A-Za-z]:\/|\/|~\/)/.test(name) || /[\x00-\x1f\x7f]/.test(name) ||
      name.split("/").some((part) => part === ".." || part === "") || name.includes("\\"))) {
    throw new Error("Invalid package entry path");
  }
  const suspicious = names.filter((name) =>
    /(^|\/)(?:\.env(?:\..*)?|\.git|node_modules|\.npmrc|\.ssh|\.aws|\.azure|\.kube|id_(?:rsa|dsa|ecdsa|ed25519)|credentials(?:\..*)?|secrets?(?:\..*)?|service[-_]?account(?:\..*)?|\.DS_Store)(?:\/|$)/i.test(name) ||
    /(?:^|\/)[^/]*(?:private[-_]?key|access[-_]?token|client[-_]?secret)[^/]*$/i.test(name) ||
    /(?:^|\/)[^/]*\.(?:pem|p12|pfx|key|jks|keystore|kdbx)$/i.test(name));
  return {
    fileCount: entries.length,
    containsLicense: names.some((name) => /^(LICENSE|LICENCE|COPYING)(?:\.[^/]*)?$/i.test(name)),
    containsPackageJson: names.includes("package.json"),
    suspicious,
    pathsSha256: sha256(JSON.stringify([...names].sort())),
    missingRootLicenseFromPackage: hasRootLicense && !names.some((name) =>
      /^(LICENSE|LICENCE|COPYING)(?:\.[^/]*)?$/i.test(name))
  };
}

function gitHead(dir) {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: dir, timeout: 12000, encoding: "utf8", windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GIT_TERMINAL_PROMPT: "0" }
    }).trim();
  } catch { return null; }
}

function gitWorktreeClean(dir) {
  try {
    return execFileSync("git",
      ["status", "--porcelain=v1", "--untracked-files=all", "--ignore-submodules=all"],
      { cwd: dir, timeout: 12000, encoding: "utf8", windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } }
    ).trim() === "";
  } catch { return false; }
}

function parentGitlinks(root) {
  try {
    const output = execFileSync("git", ["ls-files", "--stage", "--", "components"], {
      cwd: root, timeout: 12000, encoding: "utf8", windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GIT_TERMINAL_PROMPT: "0" }
    });
    const links = new Map();
    for (const line of output.split(/\r?\n/)) {
      const match = /^160000 ([a-f0-9]{40}) 0\t(components\/[a-z][a-z0-9-]*)$/.exec(line);
      if (match) links.set(match[2], match[1]);
    }
    return links;
  } catch { return null; }
}

async function readIfPresent(filename) {
  try { return await fs.readFile(filename, "utf8"); }
  catch (error) { if (error?.code === "ENOENT") return null; throw error; }
}

function dryPack(directory, cacheDir, hasRootLicense) {
  // Invoke the Node npm CLI directly on Windows: never shell-concatenate args.
  const npmCli = path.join(path.dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js");
  if (process.platform === "win32" && !fsSync.existsSync(npmCli)) {
    return { error: "npm CLI absent at Node installation; safe dry-run unavailable" };
  }
  const command = process.platform === "win32" ? process.execPath : "npm";
  const options = {
    cwd: directory, encoding: "utf8", timeout: 90000, maxBuffer: 8 * 1024 * 1024,
    windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, npm_config_cache: cacheDir,
      npm_config_update_notifier: "false", npm_config_audit: "false",
      npm_config_fund: "false", npm_config_ignore_scripts: "true" }
  };
  try {
    const argv = ["pack", "--dry-run", "--ignore-scripts", "--offline", "--json", "--cache", cacheDir];
    const stdout = execFileSync(command, process.platform === "win32" ? [npmCli, ...argv] : argv, options);
    const result = JSON.parse(stdout);
    if (!Array.isArray(result) || result.length !== 1) throw new Error("Unrecognized pack JSON");
    return inspectPackageFiles(result[0].files, hasRootLicense);
  } catch (error) {
    return { error: "npm pack dry-run failed (scripts disabled): " +
      String(error?.message || error).split("\n")[0].slice(0, 240) };
  }
}

export async function auditComponent(root, id, source, options = {}) {
  if (!permittedId(id)) throw new Error("Invalid component identifier");
  const dir = path.join(root, "components", id);
  const result = { id, sourceType: source.sourceType, revision: source.revision || null,
    releaseVersion: source.release?.version || null, checkout: null, license: null,
    package: null, holds: [], reviews: [] };
  let exists;
  try { exists = (await fs.stat(dir)).isDirectory(); }
  catch (error) { if (error?.code === "ENOENT") exists = false; else throw error; }
  if (!exists) {
    result.holds.push("component-checkout-unavailable");
    return result;
  }
  if (source.sourceType === "git") {
    result.checkout = gitHead(dir);
    if (!exactSha(source.revision) || result.checkout !== source.revision) {
      result.holds.push("source-pin-mismatch");
      // Do not claim anything about bytes from an unverified checkout.
      return result;
    }
    result.worktreeClean = gitWorktreeClean(dir);
    if (!result.worktreeClean) {
      result.holds.push("component-checkout-dirty");
      // A checked-out HEAD alone does not prove the package/LICENSE bytes match.
      return result;
    }
  } else {
    result.reviews.push("workspace-only-source-not-a-distributable-git-pin");
  }
  const licenseText = await readIfPresent(path.join(dir, "LICENSE"));
  const pkgText = await readIfPresent(path.join(dir, "package.json"));
  let pkg = null;
  if (pkgText !== null) {
    try { pkg = JSON.parse(pkgText); }
    catch { result.holds.push("malformed-package-json"); }
  }
  result.license = classifyLicense(licenseText, pkg?.license);
  if (!result.license.fullText) result.holds.push("full-license-text-unavailable");
  if (!result.license.matchesDeclaration) result.holds.push("license-metadata-mismatch");
  if (pkg) {
    result.package = {
      name: pkg.name || null, version: pkg.version || null, license: pkg.license || null,
      private: pkg.private === true, packageJsonSha256: sha256(pkgText),
      declaredFiles: Array.isArray(pkg.files) ? pkg.files.length : null,
      runtimeLocalFileDependency: Object.values({ ...pkg.dependencies, ...pkg.optionalDependencies })
        .some((value) => typeof value === "string" && /^file:\.\.?[\\/]/i.test(value)),
      devLocalFileDependency: Object.values(pkg.devDependencies || {})
        .some((value) => typeof value === "string" && /^file:\.\.?[\\/]/i.test(value))
    };
    if (result.package.private) result.reviews.push("private-package-distribution-policy");
    if (result.package.runtimeLocalFileDependency) result.holds.push("runtime-local-file-dependency");
    if (result.package.devLocalFileDependency) result.reviews.push("dev-local-file-dependency-requires-clean-build-review");
    if (result.releaseVersion && result.package.version !== result.releaseVersion) {
      result.reviews.push("release-version-differs-from-source-package");
    }
    if (options.pack) {
      const cache = await fs.mkdtemp(path.join(os.tmpdir(), "essemble-t12-npm-"));
      try { result.package.pack = dryPack(dir, cache, licenseText !== null); }
      finally { await fs.rm(cache, { recursive: true, force: true }); }
      if (result.package.pack.error) result.holds.push("pack-dry-run-failed");
      else {
        if (!result.package.pack.containsPackageJson) result.holds.push("package-json-not-packed");
        if (result.package.pack.missingRootLicenseFromPackage) result.holds.push("license-not-packed");
        if (result.package.pack.suspicious.length) result.holds.push("sensitive-package-paths");
      }
    }
  } else if (pkgText === null) {
    result.reviews.push("non-npm-package-route-requires-owner-inventory");
  }
  result.reviews.push("combined-distribution-and-third-party-notices-owner-review");
  return result;
}

export async function auditDistribution(root = ROOT, options = {}) {
  const lockBytes = await fs.readFile(path.join(root, "essemble.lock.json"));
  const lock = JSON.parse(lockBytes.toString("utf8"));
  const ids = Object.keys(lock.components || {}).sort();
  const indexedGitlinks = parentGitlinks(root);
  const components = [];
  for (const id of ids) {
    const item = await auditComponent(root, id, lock.components[id], options);
    if (item.sourceType === "git") {
      const link = indexedGitlinks?.get(`components/${id}`) || null;
      item.parentGitlinkRevision = link;
      if (indexedGitlinks === null) item.reviews.push("parent-git-index-unavailable");
      else if (!link) item.reviews.push("source-checkout-not-indexed-as-gitlink");
      else if (link !== item.revision) item.holds.push("source-gitlink-pin-mismatch");
    }
    components.push(item);
  }
  const umbrellaPkgText = await fs.readFile(path.join(root, "package.json"), "utf8");
  const umbrellaPkg = JSON.parse(umbrellaPkgText);
  const licenseText = await readIfPresent(path.join(root, "LICENSE"));
  const umbrella = {
    name: umbrellaPkg.name, version: umbrellaPkg.version, private: umbrellaPkg.private === true,
    license: classifyLicense(licenseText, umbrellaPkg.license),
    holds: [], reviews: ["owner-license-selection-required", "npm-publication-approval-required"]
  };
  if (!umbrella.license.fullText) umbrella.holds.push("full-license-text-unavailable");
  if (umbrella.private) umbrella.reviews.push("private-package-distribution-policy");
  if (options.pack) {
    const cache = await fs.mkdtemp(path.join(os.tmpdir(), "essemble-t12-npm-"));
    try { umbrella.pack = dryPack(root, cache, licenseText !== null); }
    finally { await fs.rm(cache, { recursive: true, force: true }); }
    if (umbrella.pack.error) umbrella.holds.push("pack-dry-run-failed");
    else if (umbrella.pack.suspicious.length) umbrella.holds.push("sensitive-package-paths");
  }
  const summary = {
    components: ids.length,
    gitBacked: components.filter((item) => item.sourceType === "git").length,
    verifiedGitPins: components.filter((item) => item.sourceType === "git" &&
      item.checkout === item.revision).length,
    cleanGitPins: components.filter((item) => item.sourceType === "git" &&
      item.checkout === item.revision && item.worktreeClean).length,
    indexedGitlinks: indexedGitlinks?.size ?? null,
    matchingIndexedGitlinks: components.filter((item) => item.sourceType === "git" &&
      item.parentGitlinkRevision === item.revision).length,
    gitCheckoutsNotIndexed: components.filter((item) => item.sourceType === "git" &&
      item.parentGitlinkRevision === null).map((item) => item.id),
    fullLicense: components.filter((item) => item.license?.fullText).length,
    abbreviatedLicense: components.filter((item) => item.license?.abbreviated).length,
    unavailable: components.filter((item) => item.holds.includes("component-checkout-unavailable")).length,
    npmPackages: components.filter((item) => item.package).length,
    dryRunPackages: components.filter((item) => item.package?.pack && !item.package.pack.error).length,
    privatePackages: components.filter((item) => item.package?.private).length,
    heldComponents: components.filter((item) => item.holds.length > 0).length
  };
  return {
    schemaVersion: 1, authority: "candidate-only", sourceLockSha256: sha256(lockBytes),
    packMode: options.pack ? "source-checkout-npm-dry-run-no-scripts" : "not-run",
    umbrella, summary, components,
    releaseAccepted: false,
    outstanding: ["owner-license-and-redistribution-decision", "third-party-and-native-notice-review",
      "fresh-built-artifact-inventory", "independent-unpacked-consumer-smoke", "authorized-release"]
  };
}

export function resolveAuditOutput(root, target) {
  if (typeof target !== "string" || !/^evidence\/t12-[a-z0-9-]+\.json$/.test(target)) {
    throw new Error("Audit output must be a candidate JSON report under evidence/");
  }
  return path.resolve(root, target);
}

export async function writeAuditReport(root, target, report) {
  const absolute = resolveAuditOutput(root, target);
  const directory = path.dirname(absolute);
  await fs.mkdir(directory, { recursive: true });
  const safeDir = path.join(await fs.realpath(root), "evidence");
  if (await fs.realpath(directory) !== safeDir) {
    throw new Error("Audit output evidence directory cannot redirect outside the checkout");
  }
  try {
    const info = await fs.lstat(absolute);
    if (!info.isFile() || info.isSymbolicLink()) {
      throw new Error("Audit destination is not a regular candidate JSON file");
    }
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  // Never follow a pre-existing destination symlink, and leave the previous
  // candidate receipt intact if a temporary write or rename fails.
  const temp = path.join(directory, `.t12-${randomUUID()}.tmp`);
  try {
    const handle = await fs.open(temp, "wx", 0o600);
    try {
      await handle.writeFile(JSON.stringify(report, null, 2) + "\n");
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fs.rename(temp, absolute);
  } finally {
    await fs.rm(temp, { force: true });
  }
}

async function main() {
  const args = process.argv.slice(2);
  if (args.some((arg) => !["--pack", "--strict", "--json", "--out"].includes(arg) &&
    !(args[args.indexOf("--out") + 1] === arg && args.includes("--out")))) {
    throw new Error("Supported options: --pack --json --strict --out FILE");
  }
  const report = await auditDistribution(ROOT, { pack: args.includes("--pack") });
  const outputAt = args.indexOf("--out");
  if (outputAt >= 0) {
    const target = args[outputAt + 1];
    if (!target) throw new Error("--out needs a relative path");
    await writeAuditReport(ROOT, target, report);
  }
  console.log(JSON.stringify(args.includes("--json") ? report :
    { summary: report.summary, umbrella: { license: report.umbrella.license.kind,
      fullText: report.umbrella.license.fullText, private: report.umbrella.private },
      holds: report.components.filter((r) => r.holds.length).map((r) => ({ id: r.id, holds: r.holds })),
      releaseAccepted: report.releaseAccepted }, null, 2));
  if (args.includes("--strict") && (report.umbrella.holds.length ||
    report.components.some((r) => r.holds.length || r.reviews.length))) process.exitCode = 2;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
}
