import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {rootDir,loadCatalog,loadLock} from "../src/catalog.mjs";
import {loadEspackBackend} from "../src/espack-backend.mjs";
import {artifactDigest} from "../src/artifacts.mjs";
import {buildComposition,verifyReceipt} from "../src/composer.mjs";

async function fixture(t){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"essemble-candidate-"));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const catalog=await loadCatalog(),lock=await loadLock();
  const id="esenv",version="0.1.0",pin=lock.components[id],globalName="ESENV";
  const {makeManifest,libraryFromFile}=await loadEspackBackend(rootDir);
  const record=async(file,bytes)=>{
    const b=Buffer.from(bytes);
    await fs.writeFile(path.join(root,file),b);
    return {path:file,bytes:b.length,sha256:artifactDigest(b)};
  };
  const standalone=await record("ESENV.jsx",'$.global.ESENV={read:function(){return "fixture";}};\n');
  const lib=libraryFromFile({id,version,global:globalName,path:path.join(root,standalone.path),
    contract:[{name:"read",type:"function"}],provenance:{package:id,repository:pin.url,artifact:"dist/ESENV.jsx"}});
  const m=makeManifest({bundleName:id,cacheDir:"",payloads:[],accel:null,libraries:[lib],entries:[{id,range:"="+version}],capabilities:[]});
  const manifest={...await record("ESENV.manifest.json",JSON.stringify(m)),name:"ESENV.manifest.json",variant:{arch:"any",platform:"any"}};
  const buildEvidence=await record("build-evidence.json",JSON.stringify({qualification:"local-unpublished",id,baseRevision:pin.revision,manifestSha256:manifest.sha256,standaloneSha256:standalone.sha256,inputs:[standalone]}));
  const descriptor={schemaVersion:1,qualification:"local-unpublished",components:[{id,version,source:{url:pin.url,baseRevision:pin.revision},historicalRelease:{tag:"v"+version,tagCommit:"c".repeat(40)},manifest,standalone,buildEvidence}]};
  const save=()=>fs.writeFile(path.join(root,"candidate.lock.json"),JSON.stringify(descriptor));
  await save();
  const build=(extra={},requested=["esenv@0.1.0"])=>buildComposition(rootDir,catalog,lock,requested,{projectRoot:root,candidateLock:"candidate.lock.json",target:"illustrator-windows-x64",nativePolicy:"portable",...extra});
  return {root,catalog,lock,descriptor,save,build};
}
test("explicit local pure candidate lock uses ordinary named composition and reconstructs receipt",async t=>{
  const f=await fixture(t);
  await assert.rejects(f.build({candidateLock:undefined},["esenv"]),/no locked release manifest/);
  const built=await f.build(),r=built.receipt;
  assert.deepEqual(r.requested,["esenv"]);assert.deepEqual(r.closure,["esenv"]);
  assert.equal(r.inputs.length,0);assert.equal(r.sources[0].provider,"local-candidate");
  assert.equal(r.sources[0].origin.kind,"local-unpublished");
  assert.equal(r.candidateLock.qualification,"local-unpublished");
  assert.equal(r.resolved.payloads.length,0);
  assert.equal(r.targetResolution.merged.qualification,"unverified");
  assert.equal((await verifyReceipt(f.root,"dist/essemble.receipt.json",{toolRoot:rootDir,rebuild:true})).ok,true);
});
test("candidate locks cannot override releases, lie about pins, or bypass local byte identity",async t=>{
  const f=await fixture(t),row=f.descriptor.components[0];
  const base=row.source.baseRevision;
  row.source.baseRevision="0".repeat(40);await f.save();
  await assert.rejects(f.build(),/does not match source lock/);
  row.source.baseRevision=base;row.manifest.url="https://example.invalid/manifest.json";await f.save();
  await assert.rejects(f.build(),/invalid candidate lock shape/);
  delete row.manifest.url;await f.save();
  f.lock.components.esenv.release={version:"0.1.0",manifests:[]};
  await assert.rejects(f.build(),/cannot replace a locked release/);
  delete f.lock.components.esenv.release;
  await fs.appendFile(path.join(f.root,row.standalone.path)," ");
  await assert.rejects(f.build(),/artifact length mismatch/);
  await assert.rejects(fs.access(path.join(f.root,"dist")),{code:"ENOENT"});
});
test("candidate lock is an input, not an output destination; receipt preserves its provenance",async t=>{
  const f=await fixture(t);
  await assert.rejects(f.build({out:"candidate.lock.json"}),/Refusing to overwrite build input/);
  const r=await f.build();
  const file=r.receiptPath,original=await fs.readFile(file);
  const changed=JSON.parse(original);changed.sources[0].origin.version="9.9.9";
  await fs.writeFile(file,JSON.stringify(changed));
  await assert.rejects(verifyReceipt(f.root,"dist/essemble.receipt.json",{toolRoot:rootDir,rebuild:true}),/receipt candidate source mismatch/);
  await fs.writeFile(file,original);
  await fs.appendFile(path.join(f.root,"candidate.lock.json")," ");
  await assert.rejects(verifyReceipt(f.root,"dist/essemble.receipt.json",{toolRoot:rootDir}),/candidate lock drift/);
});