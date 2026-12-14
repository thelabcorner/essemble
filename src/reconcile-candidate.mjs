// Candidate-only reconciliation: source lock proposal and rollback snapshot.
// Deliberately not a CLI applying live Gitlinks or component checkouts.
// Caller-supplied review/evidence is recorded, not treated as signed authority.
import fs from "node:fs/promises";
import path from "node:path";
import { digest,planImpact,validateImpactGraph } from "./impact.mjs";
import { collectComparison,inspectComponent } from "./impact-git.mjs";
import { resolveProjectPath } from "./paths.mjs";
const SHA=/^[0-9a-f]{40}$/;
const DIGEST=/^[0-9a-f]{64}$/;
const ID=/^[a-z0-9][a-z0-9-]*$/;
function assert(condition,message){if(!condition)throw Error(message);}
const relativePath=value=>typeof value==="string"&&value&&!path.isAbsolute(value)&&
  !/[:\\]/.test(value)&&value.split("/").every(s=>s&&s!=="."&&s!=="..");
async function checkedRecord(root,record){
 assert(record&&relativePath(record.path)&&Number.isSafeInteger(record.bytes)&&record.bytes>0&&record.bytes<=8*1024*1024&&DIGEST.test(record.sha256),"Invalid qualification record");
 const file=await resolveProjectPath(root,record.path,"qualification evidence");
 const stat=await fs.stat(file);
 assert(stat.isFile()&&stat.size===record.bytes,"Qualification evidence length mismatch");
 const bytes=await fs.readFile(file);
 assert(bytes.length===record.bytes&&digest(bytes)===record.sha256,"Qualification evidence digest mismatch");
 return JSON.parse(bytes.toString("utf8"));
}
// Scope is the explicit source-pin wave, not a blanket closure of every
// changed upstream branch. Every affected consumer still needs its gates.
export async function stageSourceReconciliation(root,catalog,graphInput,request){
 const graph=validateImpactGraph(graphInput);
 assert(graph.qualification==="rollout-reviewed","Authoritative rollout graph must be independently reviewed");
 assert(request&&relativePath(request.outputDirectory)&&DIGEST.test(request.expectedLockSha256)&&
  DIGEST.test(request.expectedPlanSha256)&&Array.isArray(request.updates)&&request.updates.length>0,
  "Explicit scope, source-lock lease, reviewed plan and candidate destination required");
 const lockPath=await resolveProjectPath(root,"essemble.lock.json","source lock");
 const before=await fs.readFile(lockPath);
 assert(digest(before)===request.expectedLockSha256,"Stale source-lock lease");
 assert(Buffer.from(before.toString("utf8"),"utf8").equals(before),"Source lock must be canonical UTF-8");
 const lock=JSON.parse(before.toString("utf8"));
 const ids=new Set();
 for(const row of request.updates){
   assert(row&&ID.test(row.id)&&SHA.test(row.base)&&SHA.test(row.head)&&!ids.has(row.id)&&row.base!==row.head,"Invalid or duplicate scoped update");
   ids.add(row.id);
   assert(lock.components[row.id]?.revision===row.base,"Stale scoped pin: "+row.id);
 }
 const updates=[...request.updates].sort((a,b)=>a.id.localeCompare(b.id,"en"));
 const comparisons=updates.map(row=>collectComparison(root,catalog,lock,row.id,row.head));
 const plan=planImpact(graph,lock,comparisons);
 const planSha256=digest(plan);
 assert(planSha256===request.expectedPlanSha256,"Reviewed impact plan drift");
 assert(!plan.blockers.length,"Impact plan has unresolved blockers");
 assert(plan.changes.every(c=>c.action==="qualify-update"),"Documentation/test-only or unqualified update cannot advance source pins");
 // Require all rebuild and validation gates, not just gates for changed roots.
 const state=()=>plan.affected.map(row=>{
   const pin=lock.components[row.id];
   assert(pin?.sourceType==="git","Affected external/workspace consumer requires separate qualification: "+row.id);
   const inspected=inspectComponent(root,catalog,lock,row.id);
   assert(inspected.head===pin.revision&&!inspected.dirty,"Dirty or drifted scoped checkout: "+row.id);
   return {id:row.id,head:inspected.head,statusSha256:inspected.statusSha256};
 });
 const beforeState=state();
 const evidence=await checkedRecord(root,request.qualification);
 assert(evidence?.schemaVersion===1&&evidence.qualification==="source-pin-candidate-review"&&
   typeof evidence.reviewer==="string"&&evidence.reviewer.trim()&&
   evidence.planSha256===planSha256&&evidence.graphSha256===plan.graphSha256&&
   evidence.sourceLockSha256===request.expectedLockSha256&&Array.isArray(evidence.remote)&&Array.isArray(evidence.gates),
   "Qualification is not bound to the exact reviewed plan and source lock");
 const remote=new Map(),gateRows=new Map();
 for(const row of evidence.remote){
   assert(row&&ID.test(row.id)&&!remote.has(row.id),"Duplicate or malformed remote proof");
   const expected=updates.find(x=>x.id===row.id),pin=lock.components[row.id];
   assert(expected&&row.status==="verified"&&row.url===pin.url&&row.base===expected.base&&row.head===expected.head&&
     typeof row.source==="string"&&row.source.trim(),"Missing or mismatched exact remote proof: "+row.id);
   remote.set(row.id,row);
 }
 assert(updates.every(row=>remote.has(row.id)),"Missing exact remote proof for scope");
 const required=new Map(plan.affected.flatMap(row=>row.gates.map(gate=>[row.id+"|"+gate,{id:row.id,gate}])));
 for(const row of evidence.gates){
   const k=row?.id+"|"+row?.gate;
   assert(required.has(k)&&!gateRows.has(k)&&row.status==="pass"&&
     row.revision===(updates.find(u=>u.id===row.id)?.head??lock.components[row.id].revision),"Missing, duplicate or mismatched gate evidence: "+k);
   // Receipt bytes are verified, not merely a claimed pass flag.
   const proof=await checkedRecord(root,row.receipt);
   assert(proof.id===row.id&&proof.gate===row.gate&&proof.revision===row.revision&&
     proof.status==="pass"&&proof.planSha256===planSha256,"Gate receipt does not bind this exact candidate: "+k);
   gateRows.set(k,row);
 }
 assert(gateRows.size===required.size,"Incomplete affected consumer gate evidence");
 const proposed=structuredClone(lock);
 for(const row of updates)proposed.components[row.id].revision=row.head;
 // Published artifact records remain unchanged. Advancing source identity is
 // never evidence that new release assets or Gitlinks have been qualified.
 const proposedText=JSON.stringify(proposed,null,2)+"\n";
 const receipt={
   schemaVersion:1,qualification:"staged-source-pin-proposal-only",releaseAuthorized:false,
   planSha256,graphSha256:plan.graphSha256,qualificationRecord:request.qualification,
   scope:updates,affected:plan.affected,checkoutState:beforeState,
   before:{sha256:digest(before),text:before.toString("utf8")},
   proposed:{sha256:digest(proposedText),text:proposedText},
   releaseRecordsPreserved:true,gitlinksModified:false,
   recovery:"Previous exact source-lock bytes are embedded in before.text; original lock and checkouts were never modified."
 };
 const serialized=JSON.stringify(receipt,null,2)+"\n";
 assert(/^reconciliation\/[a-z0-9][a-z0-9-]*$/.test(request.outputDirectory),"Use a dedicated reconciliation/<wave> output directory");
 const out=await resolveProjectPath(root,request.outputDirectory,"reconciliation output");
 const parent=path.dirname(out),parentStat=await fs.lstat(parent);
 assert(parentStat.isDirectory()&&!parentStat.isSymbolicLink(),"Reconciliation parent must be a real directory");
 const rootReal=await fs.realpath(root),parentReal=await fs.realpath(parent);
 const normalize=p=>process.platform==="win32"?p.toLowerCase():p;
 assert(normalize(parentReal)===normalize(path.join(rootReal,"reconciliation")),"Reconciliation directory escapes dedicated staging root");
 // Refuse a directory that is already used for an unrelated purpose. A new
 // stage directory is an exclusive, cooperative per-wave lease. Never delete
 // an interrupted lease or overwrite an existing snapshot automatically.
 const target=path.join(out,"reconciliation.receipt.json");
 try{
   await fs.mkdir(out);
 }catch(error){
   if(error?.code!=="EEXIST")throw error;
   const existingDir=await fs.lstat(out);
   assert(existingDir.isDirectory()&&!existingDir.isSymbolicLink(),"Conflicting reconciliation destination");
   let existing;try{existing=await fs.readFile(target,"utf8");}catch(e){if(e?.code==="ENOENT")throw Error("Incomplete reconciliation lease; inspect the staged directory");throw e;}
   assert((await fs.lstat(target)).isFile(),"Conflicting reconciliation receipt type");
   assert(existing===serialized,"Conflicting reconciliation lease or receipt");
   assert(digest(await fs.readFile(lockPath))===request.expectedLockSha256&&digest(state())===digest(beforeState),"Stale reconciliation state");
   return {status:"already-staged",receiptPath:target,receipt};
 }
 const temporary=path.join(out,".receipt.pending");
 const handle=await fs.open(temporary,"wx");
 try{await handle.writeFile(serialized,"utf8");await handle.sync();}finally{await handle.close();}
 // Recheck scoped preconditions immediately before publishing the receipt.
 // This is cooperative local staging, not a lock over external Git writers.
 assert(digest(await fs.readFile(lockPath))===request.expectedLockSha256&&digest(state())===digest(beforeState),"Stale reconciliation state; incomplete lease retained");
 await checkedRecord(root,request.qualification);
 for(const row of evidence.gates)await checkedRecord(root,row.receipt);
 await fs.rename(temporary,target);
 return {status:"staged",receiptPath:target,receipt};
}
