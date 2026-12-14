// Explicit consumer-local candidate lock. Never a remote release provider.
import fs from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { artifactDigest } from "./artifacts.mjs";
import { resolveProjectPath } from "./paths.mjs";
import { normalizeManifestVariant, selectManifestVariant } from "./target.mjs";

const hex40 = /^[0-9a-f]{40}$/;
const hex64 = /^[0-9a-f]{64}$/;
const semver = /^\d+\.\d+\.\d+$/;
function exact(record, keys, label) {
  if (!record || typeof record !== "object" || Array.isArray(record) ||
      Object.keys(record).length !== keys.length || keys.some(key => !Object.hasOwn(record,key))) {
    throw new Error(label + ": invalid candidate lock shape");
  }
}
function localPath(value) {
  return typeof value === "string" && value.length > 0 && !path.isAbsolute(value) &&
    !/[:\\]/.test(value) && value.split("/").every(part => part && part !== "." && part !== "..");
}
async function readRecord(root, record, label) {
  exact(record, ["path","bytes","sha256"], label);
  if (!localPath(record.path) || !Number.isSafeInteger(record.bytes) || record.bytes < 1 ||
      record.bytes > 8*1024*1024 || !hex64.test(record.sha256)) throw new Error(label + ": invalid local artifact identity");
  const file = await resolveProjectPath(root, record.path, label);
  const stat = await fs.stat(file);
  if (!stat.isFile() || stat.size !== record.bytes) throw new Error(label + ": candidate artifact length mismatch");
  const bytes = await fs.readFile(file);
  if (bytes.length !== record.bytes || artifactDigest(bytes) !== record.sha256) throw new Error(label + ": candidate artifact digest mismatch");
  return {file,bytes,record};
}
export async function loadCandidateLock(root, filename, catalog, lock) {
  if (!localPath(filename)) throw new Error("candidate lock must be an explicit relative project path");
  const file = await resolveProjectPath(root, filename, "candidate lock");
  const stat = await fs.stat(file);
  if (!stat.isFile() || stat.size < 1 || stat.size > 1024*1024) throw new Error("candidate lock size is invalid");
  const bytes = await fs.readFile(file);
  if(bytes.length!==stat.size)throw new Error("candidate lock changed while reading");
  const descriptor = JSON.parse(bytes.toString("utf8"));
  exact(descriptor, ["schemaVersion","qualification","components"], "candidate lock");
  if (descriptor.schemaVersion !== 1 || descriptor.qualification !== "local-unpublished" ||
      !Array.isArray(descriptor.components) || !descriptor.components.length || descriptor.components.length > 64) {
    throw new Error("unsupported candidate lock");
  }
  const rows = new Map();
  for (const row of descriptor.components) {
    exact(row, ["id","version","source","historicalRelease","manifest","standalone","buildEvidence"], "candidate row");
    const {id,version,source,historicalRelease,manifest} = row;
    if (typeof id !== "string" || rows.has(id) || typeof version !== "string" || !semver.test(version)) throw new Error("duplicate or invalid candidate identity");
    exact(source, ["url","baseRevision"], id + " source");
    if (!hex40.test(source.baseRevision) || typeof source.url !== "string" ||
        !/^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\.git$/.test(source.url)) throw new Error(id+": invalid candidate source");
    if(catalog || lock){
      if(!catalog||!lock)throw Error("candidate build requires both catalog and source lock");
      const component = catalog.components.find(item => item.id === id), pin = lock.components[id];
      if (!component || component.kind !== "runtime-primitive" || component.status !== "stable" ||
          component.source.type !== "git" || pin?.sourceType !== "git") throw new Error(id + ": candidate requires a stable Git-backed runtime primitive");
      if (pin.release) throw new Error(id + ": candidate cannot replace a locked release");
      if (component.dependencies.runtime.length || component.dependencies.compose.length) throw new Error(id + ": local candidate v1 supports only independent runtime roots");
      if (source.url !== component.source.url || source.url !== pin.url || source.baseRevision !== pin.revision) throw new Error(id + ": candidate source does not match source lock");
    }
    exact(historicalRelease, ["tag","tagCommit"], id + " historical release");
    if(historicalRelease.tag !== "v"+version || !hex40.test(historicalRelease.tagCommit)) throw new Error(id + ": invalid historical tag record");
    exact(manifest, ["path","bytes","sha256","name","variant"], id + " manifest");
    const {name,variant,...identity} = manifest;
    if(name!==path.posix.basename(identity.path)||!name.endsWith(".manifest.json")||
       normalizeManifestVariant(manifest).arch!=="any"||normalizeManifestVariant(manifest).platform!=="any") {
      throw new Error(id+": local candidate must be architecture-neutral manifest");
    }
    // Validate shape here; actual bytes are verified on use, not for unrelated roots.
    for (const rec of [identity,row.standalone,row.buildEvidence]) {
      exact(rec,["path","bytes","sha256"],id+" artifact");
      if(!localPath(rec.path)||!Number.isSafeInteger(rec.bytes)||rec.bytes<1||rec.bytes>8*1024*1024||!hex64.test(rec.sha256))throw Error(id+": invalid local artifact identity");
    }
    rows.set(id,row);
  }
  return {rows,record:{path:filename,bytes:bytes.length,sha256:artifactDigest(bytes)}};
}

export async function resolveCandidateSource(root, set, id, target, validateManifest) {
  const row=set.rows.get(id);
  if(!row)throw new Error(id+": no local candidate manifest");
  const {name,variant,...identity}=row.manifest;
  selectManifestVariant([row.manifest],target);
  const manifest=await readRecord(root,identity,id+" manifest");
  const standalone=await readRecord(root,row.standalone,id+" standalone");
  const evidence=await readRecord(root,row.buildEvidence,id+" build evidence");
  const parsed=JSON.parse(manifest.bytes.toString("utf8"));
  validateManifest(parsed,id+" local candidate");
  const lib=parsed.libraries?.[0];
  if(parsed.version!==2||parsed.composer?.name!=="espack"||parsed.payloads?.length||parsed.accel||
      parsed.capabilities?.length||parsed.libraries?.length!==1||parsed.entries?.length!==1||
      parsed.entries[0].id!==id||parsed.entries[0].range!=="="+row.version||lib.id!==id||
      lib.version!==row.version||lib.requires?.length||lib.optionalRequires?.length||
      lib.artifact.sha256!==row.standalone.sha256||lib.artifact.len!==row.standalone.bytes||
      lib.artifact.b64!==standalone.bytes.toString("base64")||
      lib.provenance?.package!==id||lib.provenance?.repository!==row.source.url||
      lib.provenance?.artifact!=="dist/"+path.posix.basename(row.standalone.path)||
      lib.provenance?.commit||lib.provenance?.tag)throw new Error(id+": candidate manifest does not bind the pure standalone contract");
  const build=JSON.parse(evidence.bytes.toString("utf8"));
  if(build.qualification!=="local-unpublished"||build.id!==id||build.baseRevision!==row.source.baseRevision||
      build.manifestSha256!==identity.sha256||build.standaloneSha256!==row.standalone.sha256||
      !Array.isArray(build.inputs)||!build.inputs.length)throw new Error(id+": candidate build evidence mismatch");
  const inputs=new Set();
  for(const input of build.inputs){
    exact(input,["path","bytes","sha256"],id+" build input");
    if(!localPath(input.path)||!Number.isSafeInteger(input.bytes)||input.bytes<0||
        !hex64.test(input.sha256)||inputs.has(input.path))throw Error(id+": invalid or duplicate build input identity");
    inputs.add(input.path);
  }
  return {provider:"local-candidate",kind:"manifest",spec:id+"@"+row.version,
    file:manifest.file,path:identity.path,bytes:identity.bytes,sha256:identity.sha256,
    candidateManifest:parsed,
    origin:{kind:"local-unpublished",component:id,version:row.version,source:row.source,historicalRelease:row.historicalRelease},
    dependencies:[set.record,row.standalone,row.buildEvidence]};
}

// Verify the exact descriptor and local input closure recorded by the build.
// Do not consult today's public release catalog: an old candidate receipt
// remains local evidence even if the component is published later.
export async function verifyCandidateReceipt(root, receipt, target, validateManifest) {
  const selected=(receipt.sources||[]).filter(source=>source.provider==="local-candidate"||source.origin?.kind==="local-unpublished");
  if(!selected.length&&!receipt.candidateLock)return;
  if(!selected.length||!receipt.candidateLock)throw Error("receipt candidate lock/source mismatch");
  exact(receipt.candidateLock,["path","bytes","sha256","qualification"],"receipt candidate lock");
  const {qualification,...expected}=receipt.candidateLock;
  if(qualification!=="local-unpublished")throw Error("invalid receipt candidate qualification");
  const set=await loadCandidateLock(root,expected.path);
  if(!isDeepStrictEqual(set.record,expected))throw Error("receipt candidate lock drift");
  const ids=new Set();
  for(const source of selected){
    const id=source.origin?.component;
    if(ids.has(id)||!(receipt.requested||[]).includes(id)||(receipt.inputs||[]).some(input=>input.component===id))throw Error("receipt candidate selection mismatch: "+id);
    ids.add(id);
    const actual=await resolveCandidateSource(root,set,id,target,validateManifest);
    for(const key of ["provider","kind","spec","path","bytes","sha256","origin","dependencies"]){
      if(!isDeepStrictEqual(actual[key],source[key]))throw Error("receipt candidate source mismatch: "+id+"/"+key);
    }
  }
}