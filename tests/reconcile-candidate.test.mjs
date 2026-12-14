import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {execFileSync} from "node:child_process";
import {stageSourceReconciliation} from "../src/reconcile-candidate.mjs";
import {collectComparison,parseRawDiff,readGit} from "../src/impact-git.mjs";
import {digest,planImpact} from "../src/impact.mjs";
import {auditRolloutGraph} from "../src/rollout-import.mjs";

const A="a".repeat(40),B="b".repeat(40);
test("raw Git evidence is complete, mode-sensitive and rejects malformed records",()=>{
 const raw=":100644 100644 "+A+" "+B+" M\0README.md\0";
 assert.deepEqual(parseRawDiff(raw),[{path:"README.md",status:"M",oldMode:"100644",newMode:"100644",oldObject:A,newObject:B}]);
 assert.deepEqual(parseRawDiff(""),[]);
 assert.throws(()=>parseRawDiff(raw.slice(0,-1)),/Truncated/);
 assert.throws(()=>parseRawDiff(raw.replace(" M\0"," R100\0")),/Unsupported/);
 assert.throws(()=>parseRawDiff(raw.replace(A,"0".repeat(40))),/object identity/);
 assert.throws(()=>parseRawDiff(raw+raw),/Duplicate/);
});
test("rollout importer never drops unknown edges and external consumers stay separate",()=>{
 const catalog={components:[{id:"estc",dependencies:{}},{id:"alpha",dependencies:{build:["estc"]}}]};
 const graph={edges:[{from:"extendscript-toolchain",to:"alpha",kind:"build-toolchain"}],externalEdges:[{from:"alpha",to:"arcfit",kind:"integration-vendor"}]};
 const good=auditRolloutGraph(graph,catalog);
 assert.equal(good.ok,true);assert.deepEqual(good.graph.nodes,["alpha","arcfit","estc"]);
 assert.equal(good.graph.qualification,"catalog-provisional");assert.equal(good.external.length,1);
 const bad=auditRolloutGraph({...graph,edges:[...graph.edges,{from:"unknown",to:"alpha",kind:"native-abi"},{from:"alpha",to:"estc",kind:"unknown"},graph.edges[0]]},catalog);
 assert.equal(bad.ok,false);assert.equal(bad.graph,null);assert.equal(bad.errors.length,3);
 assert.equal(auditRolloutGraph({...graph,externalEdges:[{from:"alpha",to:"mystery",kind:"integration-vendor"}]},catalog).ok,false);
});

async function fixture(t,documentationOnly=false){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),"essemble-reconcile-fixture-"));
 t.after(()=>fs.rm(root,{recursive:true,force:true}));
 await fs.mkdir(path.join(root,"components"));await fs.mkdir(path.join(root,"reconciliation"));await fs.mkdir(path.join(root,"proof"));await fs.mkdir(path.join(root,"empty-hooks"));
 const ids=["alpha","beta","unrelated"],catalog={components:[]},lock={schemaVersion:2,components:{}};
 const git=(dir,args)=>execFileSync("git",["-c","core.hooksPath="+path.join(root,"empty-hooks"),"-c","user.name=Fixture","-c","user.email=fixture@example.invalid","-c","commit.gpgsign=false",...args],{cwd:dir,encoding:"utf8",timeout:20000,stdio:["ignore","pipe","pipe"]}).trim();
 let base,head;
 for(const id of ids){
  const dir=path.join(root,"components",id);await fs.mkdir(dir);
  await fs.mkdir(path.join(dir,"src"));
  const url="https://github.com/thelabcorner/"+id+".git";
  git(dir,["init","-q"]);git(dir,["config","core.autocrlf","false"]);git(dir,["remote","add","origin",url]);
  await fs.writeFile(path.join(dir,"README.md"),"fixture\n");await fs.writeFile(path.join(dir,"src","api.ts"),"export const value = 1;\n");
  git(dir,["add","README.md","src/api.ts"]);git(dir,["commit","-qm","fixture base"]);
  const revision=git(dir,["rev-parse","HEAD"]);
  catalog.components.push({id,source:{type:"git",path:"components/"+id,url},dependencies:{}});
  lock.components[id]={sourceType:"git",url,branch:"main",revision,release:{version:"1.0.0",tagCommit:revision,manifests:[]}};
  if(id==="alpha"){
    base=revision;
    const file=documentationOnly?"README.md":"src/api.ts";
    await fs.appendFile(path.join(dir,file),documentationOnly?"docs\n":"export const another = 2;\n");
    git(dir,["add",file]);git(dir,["commit","-qm","fixture next"]);
    head=git(dir,["rev-parse","HEAD"]);git(dir,["checkout","--detach",base]);
  }
 }
 // Deliberately dirty *unrelated* source, which must not be inspected/mutated
 // by the scoped wave. These repositories are disposable test fixtures only.
 await fs.appendFile(path.join(root,"components","unrelated","README.md"),"unrelated dirty\n");
 const lockBytes=Buffer.from(JSON.stringify(lock,null,2)+"\n");await fs.writeFile(path.join(root,"essemble.lock.json"),lockBytes);
 const graph={qualification:"rollout-reviewed",nodes:ids,edges:[{from:"alpha",to:"beta",lane:"integration",evidence:"synthetic fixture reviewed edge"}]};
 const comparison=collectComparison(root,catalog,lock,"alpha",head),plan=planImpact(graph,lock,[comparison]);
 const planSha256=digest(plan);
 const record=async(relative,value)=>{
   const bytes=Buffer.from(JSON.stringify(value,null,2)+"\n");
   await fs.writeFile(path.join(root,relative),bytes);
   return {path:relative,bytes:bytes.length,sha256:digest(bytes)};
 };
 const gates=[];
 for(const row of plan.affected)for(const gate of row.gates){
   const revision=row.id==="alpha"?head:lock.components[row.id].revision;
   const proof={id:row.id,gate,revision,status:"pass",planSha256,fixture:true};
   gates.push({...proof,receipt:await record("proof/"+row.id+"-"+gate+".json",proof)});
 }
 const evidence={schemaVersion:1,qualification:"source-pin-candidate-review",reviewer:"synthetic test fixture",planSha256,graphSha256:plan.graphSha256,sourceLockSha256:digest(lockBytes),
    remote:[{id:"alpha",url:lock.components.alpha.url,base,head,status:"verified",source:"synthetic fixture only, no network"}],gates};
 const request={updates:[{id:"alpha",base,head}],expectedLockSha256:digest(lockBytes),expectedPlanSha256:planSha256,
   outputDirectory:"reconciliation/wave",qualification:await record("proof/qualification.json",evidence)};
 return {root,lock,lockBytes,graph,catalog,base,head,request,evidence,record};
}
test("scoped candidate-only stage is idempotent; original and unrelated source remain unchanged",async t=>{
 const f=await fixture(t),stage=()=>stageSourceReconciliation(f.root,f.catalog,f.graph,f.request);
 const r=await stage();
 assert.equal(r.status,"staged");assert.equal(r.receipt.releaseAuthorized,false);
 assert.equal(r.receipt.gitlinksModified,false);
 assert.equal(r.receipt.before.text,f.lockBytes.toString("utf8"));
 const proposed=JSON.parse(r.receipt.proposed.text);
 assert.equal(proposed.components.alpha.revision,f.head);
 assert.deepEqual(proposed.components.alpha.release,f.lock.components.alpha.release);
 assert.deepEqual(proposed.components.beta,f.lock.components.beta);
 assert.deepEqual(proposed.components.unrelated,f.lock.components.unrelated);
 assert.ok((await fs.readFile(path.join(f.root,"essemble.lock.json"))).equals(f.lockBytes));
 assert.equal(readGit(path.join(f.root,"components","alpha"),["rev-parse","HEAD"]).trim(),f.base);
 assert.match(await fs.readFile(path.join(f.root,"components","unrelated","README.md"),"utf8"),/unrelated dirty/);
 assert.equal((await stage()).status,"already-staged");
 assert.deepEqual(JSON.parse(await fs.readFile(r.receiptPath,"utf8")),r.receipt);
});
test("stale plan, dirty downstream, missing gate, bad digest, and incomplete lease reject staging",async t=>{
 const f=await fixture(t);
 const stage=(request=f.request,graph=f.graph)=>stageSourceReconciliation(f.root,f.catalog,graph,request);
 await assert.rejects(stage({...f.request,expectedLockSha256:"0".repeat(64)}),/Stale source-lock/);
 await assert.rejects(stage({...f.request,expectedPlanSha256:"0".repeat(64)}),/plan drift/);
 await assert.rejects(stage(f.request,{...f.graph,qualification:"catalog-provisional"}),/independently reviewed/);
 const beta=path.join(f.root,"components","beta","README.md"),old=await fs.readFile(beta);
 await fs.appendFile(beta,"dirty consumer\n");await assert.rejects(stage(),/Dirty or drifted scoped checkout: beta/);await fs.writeFile(beta,old);
 const incomplete=structuredClone(f.evidence);incomplete.gates.pop();
 const q=await f.record("proof/incomplete.json",incomplete);
 await assert.rejects(stage({...f.request,qualification:q}),/Incomplete affected consumer gate evidence/);
 const gate=f.evidence.gates[0].receipt,file=path.join(f.root,gate.path),gateBytes=await fs.readFile(file);
 await fs.writeFile(file,Buffer.from(gateBytes.toString().replace('"pass"','"fail"')));
 await assert.rejects(stage(),/digest mismatch/);await fs.writeFile(file,gateBytes);
 await assert.rejects(stage({...f.request,outputDirectory:"components/unrelated/new-wave"}),/dedicated reconciliation/);
 await fs.mkdir(path.join(f.root,f.request.outputDirectory));
 await assert.rejects(stage(),/Incomplete reconciliation lease/);
 assert.ok((await fs.readFile(path.join(f.root,"essemble.lock.json"))).equals(f.lockBytes));
});
test("document-only updates never advance pins through scoped staging",async t=>{
 const f=await fixture(t,true);
 await assert.rejects(stageSourceReconciliation(f.root,f.catalog,f.graph,f.request),/Documentation\/test-only/);
 await assert.rejects(fs.access(path.join(f.root,f.request.outputDirectory)),{code:"ENOENT"});
});
