// T09 pilot: component declaration is separate from its immutable source witness.
// No source-lock changes, manifest generation, network fetch or catalog replacement.
import fs from "node:fs/promises";
import path from "node:path";
import {createHash} from "node:crypto";
import {parseExpressionAt} from "acorn";
import {inspectComponent,readGit} from "./impact-git.mjs";

export const PILOT_IDS=Object.freeze(["esb64","espack","esrand"]);
export const OWNER_DESCRIPTOR_PATH="essemble.component.json";
export const LANES=Object.freeze(["runtime","build","compose","native","optionalRuntime","validation","benchmark","prototype","integration"]);
const ID=/^[a-z0-9][a-z0-9-]*$/, SHA=/^[0-9a-f]{40}$/, DIGEST=/^[0-9a-f]{64}$/, VERSION=/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const fail=message=>{throw new Error(message);};
const assert=(condition,message)=>{if(!condition)fail(message);};
const record=x=>x!==null&&typeof x==="object"&&!Array.isArray(x);
const own=(x,k)=>Object.hasOwn(x,k);
function keys(x,expected,label){
  assert(record(x),label+" must be an object");
  for(const k of Object.keys(x))assert(expected.includes(k),label+": unknown field "+k);
  for(const k of expected)assert(own(x,k),label+": missing field "+k);
}
function str(x,label,pattern){assert(typeof x==="string"&&x.trim()===x&&x.length>0&&(!pattern||pattern.test(x)),label+": invalid string");}
function unique(xs,label,validate,key=x=>x){
  assert(Array.isArray(xs),label+" must be an array");
  const seen=new Set();
  for(const x of xs){validate(x);const k=key(x);assert(!seen.has(k),label+": duplicate "+k);seen.add(k);}
}
const canonical=x=>Array.isArray(x)?x.map(canonical):record(x)?Object.fromEntries(Object.keys(x).sort().map(k=>[k,canonical(x[k])])):x;
const encoded=x=>JSON.stringify(canonical(x));
const same=(a,b)=>encoded(a)===encoded(b);
const sha=x=>createHash("sha256").update(x).digest("hex");

// JSON.parse validates syntax; walk the parsed expression to catch duplicate
// *decoded* keys before accepting the value. Unknown/duplicate fields fail closed.
export function parseStrictJson(text){
  const value=JSON.parse(text);
  const ast=parseExpressionAt(text,0,{ecmaVersion:2022});
  function visit(node){
    if(node.type==="ObjectExpression"){
      const seen=new Set();
      for(const p of node.properties){
        const k=p.key.value;
        assert(typeof k==="string","Invalid JSON key");
        assert(!seen.has(k),"Duplicate JSON key: "+k);
        seen.add(k);visit(p.value);
      }
    }else if(node.type==="ArrayExpression")for(const item of node.elements)visit(item);
  }
  visit(ast);return value;
}
function fileRef(x,label){
  str(x,label,/^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/);
  assert(x.split("/").every(p=>p!=="."&&p!==".."),label+": unsafe evidence path");
}
function strictDescriptor(d){
  keys(d,["schemaVersion","id","displayName","aliases","kind","status","source","identity","capabilities","dependencies","capabilityRefs","artifacts","verification","compatibility","license","evidence"],"descriptor");
  assert(d.schemaVersion===1,"Unsupported descriptor schemaVersion; explicit migration required");
  str(d.id,"id",ID);str(d.displayName,"displayName");str(d.kind,"kind",ID);
  assert(["stable","preview"].includes(d.status),"Invalid status");
  unique(d.aliases,"aliases",x=>str(x,"alias",ID));
  keys(d.source,["url"],"source");str(d.source.url,"source.url",/^https:\/\/[^\s]+\.git$/);
  keys(d.identity,["packageName","version","namespaces"],"identity");
  str(d.identity.packageName,"packageName",ID);str(d.identity.version,"version",VERSION);
  unique(d.identity.namespaces,"namespaces",x=>str(x,"namespace",/^[A-Za-z_$][A-Za-z0-9_$]*$/));
  assert(d.identity.namespaces.length>0,"Missing API namespace");
  unique(d.capabilities,"capabilities",x=>str(x,"capability",ID));
  keys(d.dependencies,LANES,"dependencies");
  for(const lane of LANES)unique(d.dependencies[lane],lane,x=>str(x,"dependency",ID));
  unique(d.capabilityRefs,"capabilityRefs",x=>{
    keys(x,["component","capability","lane","mode"],"capability ref");
    str(x.component,"capability component",ID);str(x.capability,"capability",ID);
    assert(LANES.includes(x.lane),"Unknown capability lane");
    assert(["required","optional"].includes(x.mode),"Invalid capability mode");
  },x=>[x.component,x.capability,x.lane].join(":"));
  unique(d.artifacts,"artifact refs",x=>{
    keys(x,["kind","name","releaseVersion","manifestVersion","variant"],"artifact ref");
    assert(x.kind==="espack-manifest"&&x.manifestVersion===2,"Artifact must reference ESPACK manifest-v2");
    str(x.name,"artifact name",/^[A-Za-z0-9_.-]+\.manifest\.json$/);
    str(x.releaseVersion,"release version",VERSION);
    // Exact variant validated against the lock below; no new variant semantics here.
    assert(record(x.variant)&&own(x.variant,"arch")&&Object.keys(x.variant).every(k=>["arch","platform"].includes(k)),"Malformed manifest variant");
    assert(["any","x64","x86","arm64"].includes(x.variant.arch)&&(!own(x.variant,"platform")||["any","windows","macos","linux"].includes(x.variant.platform)),"Invalid manifest variant");
  },x=>x.name);
  keys(d.verification,["static","engine","benchmark","native"],"verification");
  for(const lane of Object.keys(d.verification))unique(d.verification[lane],"verification "+lane,x=>str(x,"npm script",/^[a-zA-Z0-9:_-]+$/));
  assert(d.verification.static.length>0,"Missing static verification lane");
  keys(d.compatibility,["evidencePath"],"compatibility");fileRef(d.compatibility.evidencePath,"compatibility evidence");
  keys(d.license,["spdx","noticePath"],"license");str(d.license.spdx,"SPDX identifier",/^[A-Za-z0-9.+-]+$/);fileRef(d.license.noticePath,"license notice");
  unique(d.evidence,"evidence",x=>{
    keys(x,["path","sha256"],"evidence");fileRef(x.path,"evidence path");str(x.sha256,"evidence sha256",DIGEST);
  },x=>x.path);
  for(const p of ["package.json",d.compatibility.evidencePath,d.license.noticePath])assert(d.evidence.some(x=>x.path===p),"Missing evidence: "+p);
}
function checkOrigin(item){
  keys(item.origin,["kind","owner","reason","expires"],"origin");
  assert(["transition-candidate","component-owned"].includes(item.origin.kind),"Unknown descriptor origin");
  assert(item.origin.owner===item.descriptor.id,"Origin owner mismatch");
  str(item.origin.reason,"origin reason");
  if(item.origin.kind==="component-owned")assert(item.origin.expires===null,"Owner descriptor must not claim transition expiry");
  else str(item.origin.expires,"origin expiry");
}
function project(d,legacy){
  return {id:d.id,displayName:d.displayName,aliases:d.aliases,kind:d.kind,status:d.status,
    source:{type:"git",url:d.source.url,path:legacy.source.path},capabilities:d.capabilities,dependencies:d.dependencies};
}
function validateGraph(catalog){
  assert(catalog.schemaVersion===1&&same(catalog.dependencyScopes,LANES),"Unsupported catalog dependency lanes");
  const byId=new Map(),names=new Map();
  for(const c of catalog.components){
    str(c.id,"component id",ID);assert(!byId.has(c.id),"Duplicate component "+c.id);byId.set(c.id,c);
    for(const n of [c.id,...(c.aliases||[])]){
      str(n,"alias");const k=n.toLowerCase();assert(!names.has(k),"Alias collision: "+n);names.set(k,c.id);
    }
  }
  for(const c of catalog.components){
    keys(c.dependencies,LANES,c.id+" dependencies");
    for(const lane of LANES)unique(c.dependencies[lane],c.id+" "+lane,x=>{
      str(x,"dependency");assert(names.has(x.toLowerCase()),"Unknown/dangling dependency: "+x);
    },x=>names.get(x.toLowerCase()));
  }
  return byId;
}
export function generateDescriptorCatalog(baseline,lock,items){
  const legacy=validateGraph(baseline);
  assert(Array.isArray(items),"Missing pilot descriptors");
  const chosen=new Map(),receipts=[];
  for(const item of items){
    const d=item.descriptor;strictDescriptor(d);checkOrigin(item);
    assert(PILOT_IDS.includes(d.id),"Outside pilot: "+d.id);
    assert(!chosen.has(d.id),"Duplicate pilot descriptor: "+d.id);
    const old=legacy.get(d.id),pin=lock.components[d.id],w=item.witness;
    assert(old?.source.type==="git"&&pin?.sourceType==="git"&&d.source.url===pin.url&&d.source.url===old.source.url,"Source identity mismatch: "+d.id);
    assert(SHA.test(item.revision)&&item.revision===pin.revision&&w?.revision===pin.revision,"Source revision mismatch: "+d.id);
    const pkg=w.package;
    assert(pkg?.name===d.identity.packageName,"Package name identity mismatch: "+d.id);
    assert(pkg?.version===d.identity.version,"Package version identity mismatch: "+d.id);
    assert(pkg?.license===d.license.spdx,"Package license mismatch: "+d.id);
    assert(pkg?.repository?.url===d.source.url,"Package source URL mismatch: "+d.id);
    assert(record(w.files),"Missing source evidence");
    for(const e of d.evidence)assert(w.files[e.path]===e.sha256,"Source evidence digest mismatch: "+d.id+"/"+e.path);
    for(const names of Object.values(d.verification))for(const script of names)assert(typeof pkg.scripts?.[script]==="string","Unknown verification script: "+script);
    const release=pin.release;
    const manifests=release?.manifests??[];
    assert(d.artifacts.length===manifests.length,"Release manifest reference coverage mismatch: "+d.id);
    for(const ref of d.artifacts){
      const matches=manifests.filter(m=>m.name===ref.name);
      const m=matches[0];
      assert(matches.length===1&&ref.releaseVersion===release.version&&SHA.test(release.tagCommit)&&m.manifestVersion===2&&m.composer?.name==="espack"&&DIGEST.test(m.sha256)&&same(ref.variant,m.variant)&&m.entries?.some(e=>e.id===d.id&&e.range==="="+release.version),"Release manifest identity mismatch: "+d.id+"/"+ref.name);
    }
    chosen.set(d.id,d);
    receipts.push({id:d.id,origin:item.origin.kind,owner:item.origin.owner,reason:item.origin.reason,expires:item.origin.expires,revision:item.revision,sha256:sha(encoded(d)),evidence:d.evidence,release:release?{version:release.version,tagCommit:release.tagCommit}:null});
  }
  for(const id of PILOT_IDS)assert(chosen.has(id),"Missing pilot descriptor: "+id);
  const catalog={...baseline,components:baseline.components.map(c=>chosen.has(c.id)?project(chosen.get(c.id),c):c)};
  const byId=validateGraph(catalog);
  for(const d of chosen.values()){
    for(const lane of LANES)for(const dep of d.dependencies[lane])assert(byId.has(dep),"Unknown/dangling canonical dependency: "+dep);
    for(const ref of d.capabilityRefs){
      assert(d.dependencies[ref.lane].includes(ref.component),"Capability ref lacks declared dependency: "+ref.component);
      assert(byId.get(ref.component)?.capabilities.includes(ref.capability),"Unknown capability: "+ref.component+"/"+ref.capability);
    }
  }
  const drift=catalog.components.filter(c=>!same(c,legacy.get(c.id))).map(c=>({id:c.id,fields:Object.keys(c).filter(k=>!same(c[k],legacy.get(c.id)[k]))})).sort((a,b)=>a.id<b.id?-1:1);
  return {catalog,receipt:{schemaVersion:1,authoritative:false,equivalent:drift.length===0,baselineSha256:sha(encoded(baseline)),catalogSha256:sha(encoded(catalog)),lockSha256:sha(encoded(lock)),
    descriptors:receipts.sort((a,b)=>a.id<b.id?-1:1),legacy:baseline.components.filter(c=>!chosen.has(c.id)).map(c=>({id:c.id,origin:"legacy-catalog",reason:"Not yet migrated",expires:"Before T11 metadata promotion"})).sort((a,b)=>a.id<b.id?-1:1),drift}};
}
// Read regular blobs only (not symlinks, submodules, directories or worktree files).
// Hash the original bytes before decoding JSON; don't silently substitute U+FFFD.
function pinnedBlob(directory,revision,name,optional=false){
  fileRef(name,"Git blob path");
  const tree=readGit(directory,["ls-tree","-z",revision,"--",name]);
  if(tree===""&&optional)return null;
  const match=/^100(?:644|755) blob ([0-9a-f]{40})\t([^\0]+)\0$/.exec(tree);
  assert(match&&match[2]===name,"Missing or non-regular pinned blob: "+name);
  return readGit(directory,["cat-file","blob",match[1]],null);
}
const decode=bytes=>new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(bytes);
// An actual component-owned file at the exact pin takes precedence. Fallback is
// allowed only for a genuinely absent file, never a malformed or stale owner file.
export async function readPinnedComponentInput(root,catalog,lock,id){
  assert(PILOT_IDS.includes(id),"Outside T09 pilot: "+id);
  const state=inspectComponent(root,catalog,lock,id),pin=lock.components[id];
  assert(readGit(state.directory,["rev-parse","--verify",pin.revision+"^{commit}"]).trim()===pin.revision,"Missing pinned source revision: "+id);
  const owned=pinnedBlob(state.directory,pin.revision,OWNER_DESCRIPTOR_PATH,true);
  let item;
  if(owned!==null){
    item={origin:{kind:"component-owned",owner:id,reason:"Descriptor read from exact pinned component tree",expires:null},revision:pin.revision,descriptor:parseStrictJson(decode(owned))};
  }else{
    const file=path.join(root,"registry","descriptors","pilot",id+".json");
    item=parseStrictJson(decode(await fs.readFile(file)));
    keys(item,["origin","revision","descriptor"],"pilot envelope");
    assert(item.origin?.kind==="transition-candidate","Fallback must be explicitly transitional");
  }
  strictDescriptor(item.descriptor);
  checkOrigin(item);
  assert(item.descriptor.id===id,"Pilot filename identity mismatch");
  assert(item.revision===pin.revision,"Stale pilot revision: "+id);
  const files=Object.create(null);let pkg;
  for(const e of item.descriptor.evidence){
    const b=pinnedBlob(state.directory,pin.revision,e.path);
    files[e.path]=sha(b);
    if(e.path==="package.json")pkg=parseStrictJson(decode(b));
  }
  return {...item,witness:{revision:pin.revision,files,package:pkg}};
}
export async function readPilotInputs(root,catalog,lock){
  const items=[];
  for(const id of PILOT_IDS)items.push(await readPinnedComponentInput(root,catalog,lock,id));
  return items;
}
