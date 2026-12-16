import fs from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { normalizeComponentId } from "./catalog.mjs";
import { inferManifestVariant } from "./target.mjs";
import { loadEspackBackend } from "./espack-backend.mjs";

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function githubSlug(url) {
  const match = /^https:\/\/github\.com\/([^/]+)\/([^/]+?)(?:\.git)?$/.exec(String(url || ""));
  if (!match) throw new Error(`Unsupported GitHub source URL: ${url}`);
  return `${match[1]}/${match[2]}`;
}

function headers(url) {
  const result = {
    Accept: "application/vnd.github+json",
    "User-Agent": "ESsemble"
  };
  if (process.env.GITHUB_TOKEN && new URL(url).origin === "https://api.github.com") result.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  return result;
}

async function fetchOk(url, options = {}) {
  const response = await fetch(url, { ...options, headers: { ...headers(url), ...(options.headers || {}) } });
  if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
  return response;
}

async function resolveTagCommit(slug, tag) {
  const refUrl = `https://api.github.com/repos/${slug}/git/ref/tags/${encodeURIComponent(tag)}`;
  const ref = await (await fetchOk(refUrl)).json();
  let object = ref.object;
  for (let depth = 0; depth < 4 && object?.type === "tag"; depth++) {
    const tagObject = await (await fetchOk(`https://api.github.com/repos/${slug}/git/tags/${object.sha}`)).json();
    object = tagObject.object;
  }
  if (!object || object.type !== "commit" || !/^[0-9a-f]{40}$/i.test(String(object.sha || ""))) {
    throw new Error(`${slug} ${tag}: could not resolve immutable tag commit`);
  }
  return String(object.sha).toLowerCase();
}

export function artifactCacheDir(root) {
  return path.join(root, ".artifacts", "sha256");
}

export function cachedArtifactPath(root, digest, extension = ".json") {
  if (!/^[0-9a-f]{64}$/.test(digest) || !/^\.[a-z0-9]+$/.test(extension)) throw new Error("Invalid content-addressed cache key");
  return path.join(artifactCacheDir(root), digest.slice(0, 2), digest + extension);
}

export async function readComponentVersion(root, component) {
  const packagePath = path.resolve(root, component.source.path, "package.json");
  const pkg = JSON.parse(await fs.readFile(packagePath, "utf8"));
  if (!pkg.version) throw new Error(`${component.id}: package.json has no version`);
  return String(pkg.version);
}

export function parseComponentSpec(value) {
  const raw = String(value || "").trim();
  if (!raw) throw new Error("Empty component specification");
  const match = /^([^@]+?)(?:@(\d+\.\d+\.\d+))?$/.exec(raw);
  if (!match) throw new Error(`Invalid component specification: ${value}`);
  return { name: match[1], version: match[2] || null };
}

export async function discoverReleaseManifests(root, component, options = {}) {
  if (component.source.type !== "git") {
    throw new Error(`${component.id}: release artifacts require a git-backed component`);
  }
  const slug = githubSlug(component.source.url);
  const requestedVersion = options.version || null;
  const requestedTag = options.tag || (requestedVersion ? `v${requestedVersion}` : null);
  const releaseUrl = requestedTag
    ? `https://api.github.com/repos/${slug}/releases/tags/${encodeURIComponent(requestedTag)}`
    : `https://api.github.com/repos/${slug}/releases/latest`;
  const release = await (await fetchOk(releaseUrl)).json();
  if (release.draft || release.prerelease) {
    throw new Error(`${component.id}: ${release.tag_name || requestedTag || "latest"} is not a stable published release`);
  }
  const tag = String(release.tag_name || requestedTag || "");
  const versionMatch = /^v(\d+\.\d+\.\d+)$/.exec(tag);
  if (!versionMatch) throw new Error(`${component.id}: stable release tag is not v<semver>: ${tag}`);
  const version = versionMatch[1];
  if (requestedTag && tag !== requestedTag) throw new Error("GitHub release tag mismatch: " + tag);
  if (requestedVersion && version !== requestedVersion) {
    throw new Error(`${component.id}: requested ${requestedVersion}, GitHub returned ${version}`);
  }
  const tagCommit = await resolveTagCommit(slug, tag);
  const assets = (release.assets || []).filter((asset) => String(asset.name).endsWith(".manifest.json"));
  if (!assets.length) {
    throw new Error(`${component.id}@${version}: release ${tag} has no manifest-v2 asset`);
  }

  const manifests = [];
  for (const asset of assets.sort((a, b) => String(a.name).localeCompare(String(b.name)))) {
    const bytes = Buffer.from(await (await fetchOk(asset.browser_download_url)).arrayBuffer());
    const digest = sha256(bytes);
    if (!Number.isSafeInteger(asset.size) || asset.size !== bytes.length) throw new Error("Release asset size mismatch: " + asset.name);
    if (asset.digest != null && asset.digest !== "sha256:" + digest) throw new Error("Release asset digest mismatch: " + asset.name);
    const parsed = JSON.parse(bytes.toString("utf8"));
    const rootLibrary = parsed.libraries?.find(l => l.id === component.id);
    if (!rootLibrary || rootLibrary.version !== version || rootLibrary.provenance?.commit !== tagCommit || githubSlug(rootLibrary.provenance?.repository).toLowerCase() !== slug.toLowerCase()) throw new Error("Release manifest provenance mismatch: " + asset.name);
    manifests.push({
      name: String(asset.name),
      url: String(asset.browser_download_url),
      bytes: bytes.length,
      sha256: digest,
      variant: inferManifestVariant(asset.name),
      manifestVersion: Number(parsed.version),
      composer: parsed.composer ? {
        name: String(parsed.composer.name || ""),
        version: String(parsed.composer.version || "")
      } : null,
      entries: Array.isArray(parsed.entries) ? parsed.entries.map((entry) =>
        typeof entry === "string" ? { id: entry, range: "*" } : { id: String(entry.id), range: String(entry.range || "*") }
      ) : [],
      _bytes: bytes,
      _parsed: parsed
    });
  }

  return { version, tag, tagCommit, repository: slug, manifests };
}

// Cache objects are immutable. Publish a fully written, verified temporary
// file using an exclusive hard link; concurrent writers can never expose
// partially written bytes or replace an existing object.
async function readCacheObject(file, artifact) {
  const stat = await fs.lstat(file);
  if (!stat.isFile()) throw new Error("Cache object is not a regular file: " + file);
  const bytes = await fs.readFile(file);
  if (bytes.length !== artifact.bytes || sha256(bytes) !== artifact.sha256) throw new Error("Cached artifact mismatch: " + file);
  return bytes;
}
async function prepareCacheDirectory(root, digest) {
  let dir = path.resolve(root);
  for (const name of [".artifacts", "sha256", digest.slice(0, 2)]) {
    dir = path.join(dir, name);
    try { await fs.mkdir(dir); } catch (e) { if (e?.code !== "EEXIST") throw e; }
    if (!(await fs.lstat(dir)).isDirectory()) throw new Error("Cache directory is not a real directory: " + dir);
  }
}
async function publishCacheObject(root, artifact, bytes) {
  const destination = cachedArtifactPath(root, artifact.sha256);
  if (bytes.length !== artifact.bytes || sha256(bytes) !== artifact.sha256) throw new Error("Downloaded artifact mismatch for " + artifact.name);
  await prepareCacheDirectory(root, artifact.sha256);
  const temporary = destination + "." + randomUUID() + ".tmp";
  try {
    await fs.writeFile(temporary, bytes, { flag: "wx" });
    try { await fs.link(temporary, destination); }
    catch (e) { if (e?.code !== "EEXIST") throw e; }
    await readCacheObject(destination, artifact);
    return destination;
  } finally { await fs.rm(temporary, { force: true }); }
}
export async function cacheManifestArtifact(root, artifact) {
  const destination = cachedArtifactPath(root, artifact.sha256);
  await prepareCacheDirectory(root, artifact.sha256);
  try { await readCacheObject(destination, artifact); return destination; }
  catch (e) { if (e?.code !== "ENOENT") throw e; }
  const bytes = artifact._bytes || Buffer.from(await (await fetchOk(artifact.url)).arrayBuffer());
  return publishCacheObject(root, artifact, bytes);
}
export async function ensureCachedManifest(root, artifact, options = {}) {
  const destination = cachedArtifactPath(root, artifact.sha256);
  await prepareCacheDirectory(root, artifact.sha256);
  try { await readCacheObject(destination, artifact); return destination; }
  catch (e) { if (e?.code !== "ENOENT") throw e; }
  if (options.fallbackRoot && path.resolve(options.fallbackRoot) !== path.resolve(root)) {
    const fallback = cachedArtifactPath(options.fallbackRoot, artifact.sha256);
    let bytes;
    try { bytes = await readCacheObject(fallback, artifact); }
    catch (e) { if (e?.code !== "ENOENT") throw e; }
    if (bytes) return publishCacheObject(root, artifact, bytes);
  }
  const bytes = Buffer.from(await (await fetchOk(artifact.url)).arrayBuffer());
  return publishCacheObject(root, artifact, bytes);
}

export async function lockReleaseManifests(root, catalog, lock, requestedValues, options = {}) {
  const result = structuredClone(lock);
  const rows = [];
  const { validateManifest } = await loadEspackBackend(root);
  for (const value of requestedValues) {
    const spec = parseComponentSpec(value);
    const id = normalizeComponentId(catalog, spec.name);
    const component = catalog.components.find((item) => item.id === id);
    const release = await discoverReleaseManifests(root, component, { version: spec.version });
    for (const manifest of release.manifests) {
      if (manifest.manifestVersion !== 2) {
        throw new Error(`${id}: ${manifest.name} is manifest v${manifest.manifestVersion}, expected v2`);
      }
      validateManifest(manifest._parsed, `${id}:${manifest.name}`);
      if (manifest.composer?.name !== "espack") {
        throw new Error(`${id}: ${manifest.name} is not an ESPACK-composed manifest`);
      }
      if (!manifest.entries.some((entry) => entry.id === id)) {
        throw new Error(`${id}: ${manifest.name} does not expose ${id} as an entry root`);
      }
      await cacheManifestArtifact(options.cacheRoot || root, manifest);
    }
    const clean = {
      version: release.version,
      tag: release.tag,
      tagCommit: release.tagCommit,
      repository: release.repository,
      manifests: release.manifests.map(({ _bytes, _parsed, ...manifest }) => manifest)
    };
    result.components[id] = { ...result.components[id], release: clean };
    rows.push({ id, ...clean });
  }
  result.schemaVersion = 2;
  result.generatedAt = new Date().toISOString().slice(0, 10);
  return { lock: result, rows };
}

export async function writeLock(root, lock) {
  await fs.writeFile(path.join(root, "essemble.lock.json"), JSON.stringify(lock, null, 2) + "\n", "utf8");
}

export function artifactDigest(bytes) {
  return sha256(bytes);
}