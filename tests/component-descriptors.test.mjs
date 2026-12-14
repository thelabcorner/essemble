import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {execFileSync,spawnSync} from "node:child_process";
import {createHash} from "node:crypto";
import {loadCatalog,loadLock,loadProfiles,rootDir} from "../src/catalog.mjs";
import {resolveSelection} from "../src/resolver.mjs";
import {parseStrictJson,generateDescriptorCatalog,readPilotInputs,readPinnedComponentInput,OWNER_DESCRIPTOR_PATH} from "../src/component-descriptors.mjs";

const catalog=await loadCatalog(),lock=await loadLock(),profiles=await loadProfiles();
const ids=["esrand","esb64","espack"];
const input=await readPilotInputs(rootDir,catalog,lock);
const generate=(items=input,c=catalog,l=lock)=>generateDescriptorCatalog(c,l,items);
const altered=(id,change)=>input.map(item=>item.descriptor.id===id ? {...item,descriptor:change(structuredClone(item.descriptor))}:item);

test("strict descriptor JSON rejects duplicate decoded keys at every level",()=>{
  assert.throws(()=>parseStrictJson('{"id":"a","id":"b"}'),/duplicate/i);
  assert.throws(()=>parseStrictJson('{"outer":{"id":1,"\\u0069d":2}}'),/duplicate/i);
  assert.deepEqual(parseStrictJson('{"outer":{"id":1},"id":2}'),{outer:{id:1},id:2});
});
test("actual pinned pilot generates equivalent catalog deterministically and reports provenance",()=>{
  const a=generate(),b=generate([...input].reverse());
  assert.deepEqual(a,b);
  assert.deepEqual(a.catalog,catalog);
  assert.deepEqual(a.receipt.descriptors.map(x=>x.id),[...ids].sort());
  assert.equal(a.receipt.authoritative,false);
  assert.equal(a.receipt.legacy.length,catalog.components.length-ids.length);
  for(const d of a.receipt.descriptors){
    assert.equal(d.revision,lock.components[d.id].revision);
    assert.match(d.sha256,/^[0-9a-f]{64}$/);
    assert.equal(d.origin,"transition-candidate");
  }
  for(const p of profiles)assert.deepEqual(resolveSelection(a.catalog,p.selection,p.scopes),resolveSelection(catalog,p.selection,p.scopes));
  for(const c of catalog.components)for(const lane of catalog.dependencyScopes)assert.deepEqual(resolveSelection(a.catalog,[c.id],[lane]),resolveSelection(catalog,[c.id],[lane]));
  assert.deepEqual(resolveSelection(a.catalog,["esb64"],["compose"]).cycles,[["esb64","espack"]]);
});
test("unknown fields, unknown schema, malformed evidence, duplicates and missing pilot fail",()=>{
  for(const change of [
    d=>({...d,schemaVersion:2}),
    d=>({...d,extra:true}),
    d=>({...d,identity:{...d.identity,extra:true}}),
    d=>({...d,evidence:[...d.evidence,{path:"../LICENSE",sha256:"x"}]}),
    d=>({...d,aliases:[...d.aliases,...d.aliases]}),
    d=>({...d,dependencies:{...d.dependencies,runtime:["esrand","esrand"]}})
  ]) assert.throws(()=>generate(altered("esrand",change)));
  assert.throws(()=>generate([...input,input[0]]),/duplicate/i);
  assert.throws(()=>generate(input.filter(x=>x.descriptor.id!=="espack")),/pilot|missing/i);
});
test("rejects aliases, dangling typed dependencies and capability references, identity drift",()=>{
  assert.throws(()=>generate(altered("esrand",d=>({...d,aliases:["es-b64"]}))),/alias|collision/i);
  assert.throws(()=>generate(altered("esrand",d=>({...d,dependencies:{...d.dependencies,runtime:["missing"]}}))),/unknown|dangling/i);
  assert.throws(()=>generate(altered("esb64",d=>({...d,capabilityRefs:[{component:"esabi",capability:"not-real",lane:"native",mode:"required"}]}))),/capability/i);
  assert.throws(()=>generate(altered("esrand",d=>({...d,identity:{...d.identity,version:"9.9.9"}}))),/version/i);
  assert.throws(()=>generate(altered("esrand",d=>({...d,source:{url:"https://example.com/other.git"}}))),/source/i);
});
test("release references use exact lock identity; source and evidence mismatches fail",()=>{
  assert.throws(()=>generate(altered("esrand",d=>({...d,artifacts:[{...d.artifacts[0],releaseVersion:"9.9.9"}]}))),/release/i);
  assert.throws(()=>generate(altered("esrand",d=>({...d,evidence:d.evidence.map((e,i)=>i?e:{...e,sha256:"0".repeat(64)})}))),/evidence|digest/i);
  assert.throws(()=>generate(input.map((x,i)=>i?x:{...x,revision:"0".repeat(40)})),/revision/i);
});
test("valid semantic drift is visible, never silently promoted",()=>{
  const changed=generate(altered("esrand",d=>({...d,dependencies:{...d.dependencies,runtime:["esuuid"]}})));
  assert.equal(changed.receipt.equivalent,false);
  assert.ok(changed.receipt.drift.some(x=>x.id==="esrand"));
  assert.deepEqual(changed.catalog.components.find(x=>x.id==="esrand").dependencies.runtime,["esuuid"]);
});

test("real committed owner descriptor takes precedence over transition and mutable worktree",async()=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"essemble-owner-descriptor-"));
  try{
    const dir=path.join(root,"components","esrand");
    await fs.mkdir(dir,{recursive:true});
    const original=input.find(x=>x.descriptor.id==="esrand");
    const source=path.join(rootDir,"components","esrand");
    const d=structuredClone(original.descriptor);
    const git=(...args)=>execFileSync("git",args,{cwd:dir,encoding:"utf8",windowsHide:true,stdio:["ignore","pipe","pipe"]}).trim();
    git("init","-q");git("remote","add","origin",d.source.url);
    // Copy exact bytes from the pinned source, not a working tree projection.
    for(const e of d.evidence){
      const bytes=execFileSync("git",["-C",source,"show",original.revision+":"+e.path],{windowsHide:true});
      await fs.mkdir(path.dirname(path.join(dir,e.path)),{recursive:true});
      await fs.writeFile(path.join(dir,e.path),bytes);
    }
    git("add","--",...d.evidence.map(e=>e.path));
    const commit=message=>git("-c","user.name=Descriptor fixture","-c","user.email=fixture@example.invalid","commit","-qm",message);
    commit("baseline");
    const localLock=structuredClone(lock);
    const fallbackDir=path.join(root,"registry","descriptors","pilot");
    await fs.mkdir(fallbackDir,{recursive:true});
    const fallback=async revision=>{
      localLock.components.esrand.revision=revision;
      await fs.writeFile(path.join(fallbackDir,"esrand.json"),JSON.stringify({origin:original.origin,revision,descriptor:d}));
    };
    await fallback(git("rev-parse","HEAD"));
    const before=await readPinnedComponentInput(root,catalog,localLock,"esrand");
    assert.equal(before.origin.kind,"transition-candidate");
    // No self-referential commit digest in the descriptor itself.
    await fs.writeFile(path.join(dir,OWNER_DESCRIPTOR_PATH),JSON.stringify(d));
    git("add","--",OWNER_DESCRIPTOR_PATH);commit("owner declaration");
    const ownedRevision=git("rev-parse","HEAD");
    await fallback(ownedRevision);
    // Deliberately corrupt only the mutable checkout; reads must use the pinned tree.
    await fs.writeFile(path.join(dir,OWNER_DESCRIPTOR_PATH),"{broken");
    await fs.writeFile(path.join(dir,"README.md"),"mutable README");
    const owned=await readPinnedComponentInput(root,catalog,localLock,"esrand");
    assert.equal(owned.origin.kind,"component-owned");
    assert.equal(owned.origin.expires,null);
    assert.deepEqual(owned.descriptor,d);
    const result=generateDescriptorCatalog(catalog,localLock,input.map(x=>x.descriptor.id==="esrand"?owned:x));
    assert.equal(result.receipt.equivalent,true);
    assert.equal(result.receipt.authoritative,false);
    // An invalid owner file at a new exact pin is a hard error, not fallback.
    git("add","--",OWNER_DESCRIPTOR_PATH);commit("malformed owner declaration");
    await fallback(git("rev-parse","HEAD"));
    await assert.rejects(readPinnedComponentInput(root,catalog,localLock,"esrand"),/JSON|property|expected/i);
    // Use a Git symlink entry without requiring OS symlink privileges.
    const blob=git("rev-parse","HEAD:"+OWNER_DESCRIPTOR_PATH);
    git("update-index","--cacheinfo","120000,"+blob+","+OWNER_DESCRIPTOR_PATH);
    commit("non-regular owner entry");
    await fallback(git("rev-parse","HEAD"));
    await assert.rejects(readPinnedComponentInput(root,catalog,localLock,"esrand"),/non-regular/i);
  }finally{await fs.rm(root,{recursive:true,force:true});}
});

test("generation CLI is deterministic, preserves exact file bytes and rejects unsupported modes",async()=>{
  const cpath=path.join(rootDir,"registry","catalog.json"),lpath=path.join(rootDir,"essemble.lock.json");
  const cb=await fs.readFile(cpath),lb=await fs.readFile(lpath);
  const run=(...args)=>spawnSync(process.execPath,[path.join(rootDir,"scripts","generate-catalog.mjs"),...args],{cwd:rootDir,encoding:"utf8",windowsHide:true});
  const a=run("--check"),b=run("--check"),c=run("--catalog");
  assert.equal(a.status,0,a.stderr);assert.equal(b.status,0,b.stderr);assert.equal(c.status,0,c.stderr);
  assert.equal(a.stdout,b.stdout);
  assert.deepEqual(JSON.parse(c.stdout),catalog);
  const receipt=JSON.parse(a.stdout);
  assert.equal(receipt.baselineFileSha256,createHash("sha256").update(cb).digest("hex"));
  assert.equal(receipt.sourceLockFileSha256,createHash("sha256").update(lb).digest("hex"));
  assert.deepEqual(await fs.readFile(cpath),cb);assert.deepEqual(await fs.readFile(lpath),lb);
  assert.notEqual(run("--write").status,0);
});
