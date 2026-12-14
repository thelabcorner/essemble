// T08: net-tree change classification and release-impact planning.
// No network, Git mutation, checkout, release or automatic pin advancement.
import { createHash } from "node:crypto";
const SHA=/^[0-9a-f]{40}$/;
const DIGEST=/^[0-9a-f]{64}$/;
const NODE=/^[a-z0-9][a-z0-9-]*$/;
export const digest=value=>createHash("sha256").update(typeof value==="string"||Buffer.isBuffer(value)?value:JSON.stringify(value)).digest("hex");
const unique=items=>[...new Set(items)].sort();
const categories=["documentation","verification","build-toolchain","runtime-api","abi-native","dependency-packaging","unknown"];
const propagating=new Set(["runtime","build","compose","native","integration"]);
const terminal=new Set(["optionalRuntime","validation","benchmark","prototype"]);
const lanes=new Set([...propagating,...terminal]);
const gates={
  documentation:["documentation-review","package-metadata-review"],
  verification:["component-tests","verification-review"],
  "build-toolchain":["clean-build","static-check","package-smoke"],
  "runtime-api":["runtime-regression","static-check","package-smoke"],
  "abi-native":["native-abi","native-build","native-consumer","target-qualification"],
  "dependency-packaging":["dependency-closure","artifact-integrity","package-smoke"],
  unknown:["owner-review","clean-build","runtime-regression","native-applicability-review","dependency-closure","artifact-integrity"]
};
const laneGates={
  runtime:["runtime-regression","package-smoke"],
  build:["clean-build","static-check","package-smoke"],
  compose:["composition-rebuild","static-check","artifact-integrity"],
  native:["native-abi","native-build","native-consumer"],
  integration:["integration-review","integration-regression","package-smoke"],
  optionalRuntime:["optional-integration-regression"],
  validation:["validation-suite"],
  benchmark:["benchmark-review"],
  prototype:["prototype-review"]
};
function validPath(file){
 return typeof file==="string"&&file.length>0&&!file.startsWith("/")&&!/[\0\r\n\\:\uFFFD]/.test(file)&&
   file.split("/").every(s=>s&&s!=="."&&s!=="..");
}
const regular=mode=>mode==="100644"||mode==="100755";
function classifyOne(change){
 if(!change||!validPath(change.path)||!["A","D","M","T"].includes(change.status)||
    !/^(000000|100644|100755|120000|160000)$/.test(change.oldMode)||
    !/^(000000|100644|100755|120000|160000)$/.test(change.newMode))throw Error("Malformed Git change record");
 const {path:file,status,oldMode,newMode}=change;
 const modes=[oldMode,newMode].filter(m=>m!=="000000");
 if(!modes.length||status==="A"&&oldMode!=="000000"||status==="D"&&newMode!=="000000"||
    ["M","T"].includes(status)&&[oldMode,newMode].includes("000000"))throw Error("Inconsistent Git change record: "+file);
 if(modes.includes("160000"))return "dependency-packaging";
 if(modes.some(m=>!regular(m))||status==="T"||modes.length===2&&oldMode!==newMode)return "unknown";
 if(/(?:^|\/)(?:AGENTS|SKILL)\.md$/i.test(file)||/^agent\//.test(file))return "unknown";
 // Only ordinary prose paths are eligible. README content can alter package
 // documentation, so it still gets an owner/package metadata review.
 if(/^(?:README(?:\.[a-z-]+)?|CHANGELOG|CHANGES|CONTRIBUTING|COMPATIBILITY|ABI|PROVENANCE|ATTRIBUTION|BUILD)\.md$/i.test(file)||
    /^docs\/[^:]+\.(md|rst|txt)$/i.test(file))return modes.every(mode=>mode==="100644")?"documentation":"unknown";
 if(/^(?:LICENSE(?:\..*)?|COPYING(?:\..*)?|NOTICE(?:\..*)?|package(?:-lock)?\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|\.gitmodules|NuGet\.Config|global\.json|Cargo\.(?:toml|lock))$/i.test(file)||
    /(?:^|\/)(?:package(?:-lock)?\.json|release-manifest\.json|[^/]+\.manifest\.json|[^/]+\.csproj|[^/]+\.nuspec)$/.test(file)||
    /^(?:dist|vendor|deps|schemas|registry|protocol|data\/knowledge-source)\//.test(file))return "dependency-packaging";
 if(/^(?:tests?|benchmarks?|evidence|fixtures)\//.test(file)||/(?:^|\/)(?:tests?|benchmarks?)\//i.test(file))return "verification";
 if(/^(?:\.github\/workflows|scripts|tooling|tools|cmake)\//.test(file)||
    /(?:^|\/)(?:CMakeLists\.txt|[^/]+\.cmake|[^/]+-build\.mjs|[^/]+\.config\.[cm]?[jt]s|tsconfig[^/]*\.json|Directory\.Build\.props|Makefile)$/.test(file))return "build-toolchain";
 if(/^(?:include|native|src\/platform|src\/core\/vipc_)\//.test(file)||/\.(?:c|cc|cpp|h|hpp|def|asm|s|dll|so|dylib|lib|a)$/i.test(file))return "abi-native";
 if(/^(?:src|sdk)\//.test(file)&&/\.(?:[cm]?[jt]sx?|cs|py|rs|go)$/i.test(file))return "runtime-api";
 return "unknown";
}
export function classifyChanges(changes){
 if(!Array.isArray(changes))throw Error("Changes must be complete Git change array");
 const seen=new Set();
 const files=changes.map(change=>{
   const category=classifyOne(change);
   if(seen.has(change.path))throw Error("Duplicate Git change: "+change.path);
   seen.add(change.path);
   return {...change,category};
 }).sort((a,b)=>a.path.localeCompare(b.path,"en"));
 const classes=categories.filter(c=>files.some(f=>f.category===c));
 const runtimeImpact=classes.some(c=>!["documentation","verification"].includes(c));
 return {files,categories:classes,runtimeImpact,documentationOnly:classes.length===1&&classes[0]==="documentation",
   verificationOnly:classes.length>0&&!runtimeImpact&&classes.includes("verification"),
   gates:unique(classes.flatMap(c=>gates[c]))};
}
// Import the provisional typed relationships without inventing the missing
// authoritative rollout graph. Runtime dependency traversal remains separate.
export function catalogImpactGraph(catalog, supplemental=[]){
 if(!Array.isArray(catalog?.components)||!Array.isArray(supplemental))throw Error("Missing catalog or supplemental evidence");
 const nodes=catalog.components.map(c=>c.id);
 const edges=[];
 for(const c of catalog.components){
   for(const [lane,deps] of Object.entries(c.dependencies||{})){
     if(!lanes.has(lane)||!Array.isArray(deps))throw Error("Unknown catalog lane: "+lane);
     for(const from of deps){
       // This relationship is explicitly resolver-only in audit-rollout-import.
       if(c.id==="esuuid"&&lane==="optionalRuntime"&&from==="esrand")continue;
       edges.push({from,to:c.id,lane,evidence:"catalog"});
     }
   }
 }
 return validateImpactGraph({qualification:"catalog-provisional",nodes,edges:[...edges,...supplemental]});
}
export function validateImpactGraph(input){
 if(!["catalog-provisional","rollout-reviewed","synthetic-test"].includes(input?.qualification)||
    !Array.isArray(input.nodes)||!Array.isArray(input.edges)||input.nodes.length>2048||input.edges.length>16384)throw Error("Invalid impact graph");
 const nodes=unique(input.nodes);
 if(nodes.length!==input.nodes.length||nodes.some(id=>typeof id!=="string"||!NODE.test(id)))throw Error("Invalid or duplicate graph node");
 const known=new Set(nodes),seen=new Set();
 const edges=input.edges.map(e=>{
   if(!e||!known.has(e.from)||!known.has(e.to)||!lanes.has(e.lane)||typeof e.evidence!=="string"||!e.evidence.trim())throw Error("Unknown or malformed impact edge");
   const k=[e.from,e.to,e.lane].join("|");
   if(seen.has(k))throw Error("Ambiguous duplicate impact edge: "+k);
   seen.add(k);return {from:e.from,to:e.to,lane:e.lane,evidence:e.evidence};
 }).sort((a,b)=>[a.from,a.to,a.lane].join("|").localeCompare([b.from,b.to,b.lane].join("|"),"en"));
 return {qualification:input.qualification,nodes,edges};
}
// Only propagating lanes enter SCCs. Validation, benchmark and optional
// relationships cannot form a release cycle.
function groupsFor(graph,ids){
 const selected=new Set(ids),out=new Map(ids.map(id=>[id,[]]));
 for(const e of graph.edges)if(propagating.has(e.lane)&&selected.has(e.from)&&selected.has(e.to))out.get(e.from).push(e.to);
 const groups=[],stack=[],on=new Set(),index=new Map(),low=new Map();let next=0;
 function visit(v){
  index.set(v,next);low.set(v,next++);stack.push(v);on.add(v);
  for(const w of out.get(v)){
   if(!index.has(w)){visit(w);low.set(v,Math.min(low.get(v),low.get(w)));}
   else if(on.has(w))low.set(v,Math.min(low.get(v),index.get(w)));
  }
  if(low.get(v)===index.get(v)){
   const g=[];let w;do{w=stack.pop();on.delete(w);g.push(w);}while(w!==v);groups.push(g.sort());
  }
 }
 for(const id of [...ids].sort())if(!index.has(id))visit(id);
 const owner=new Map();groups.forEach((g,i)=>g.forEach(id=>owner.set(id,i)));
 const pending=new Map(groups.map((g,i)=>[i,new Set()]));
 for(const e of graph.edges)if(propagating.has(e.lane)&&selected.has(e.from)&&selected.has(e.to)&&owner.get(e.from)!==owner.get(e.to))pending.get(owner.get(e.to)).add(owner.get(e.from));
 const ordered=[];
 while(pending.size){
  const ready=[...pending].filter(([,deps])=>!deps.size).map(([i])=>i).sort((a,b)=>groups[a].join("|").localeCompare(groups[b].join("|"),"en"));
  if(!ready.length)throw Error("Unexpected impact SCC cycle");
  for(const i of ready){ordered.push(groups[i]);pending.delete(i);for(const deps of pending.values())deps.delete(i);}
 }
 return ordered;
}
export function planImpact(graphInput,lock,comparisons){
 const graph=validateImpactGraph(graphInput),known=new Set(graph.nodes),seen=new Set();
 if(!Array.isArray(comparisons)||!comparisons.length)throw Error("No exact comparisons");
 const changes=comparisons.map(c=>{
   if(!c||!known.has(c.id)||seen.has(c.id)||!SHA.test(c.base)||!SHA.test(c.head)||!c.url||
      !Number.isSafeInteger(c.behind)||c.behind<0||!Number.isSafeInteger(c.ahead)||c.ahead<0||
      typeof c.complete!=="boolean")throw Error("Invalid or duplicate comparison");
   seen.add(c.id);
   const pin=lock.components[c.id];
   if(!pin||pin.sourceType!=="git"||pin.revision!==c.base||pin.url!==c.url)throw Error("Stale source pin: "+c.id);
   const classification=classifyChanges(c.changes);
   if(c.base===c.head&&(classification.files.length||c.ahead||c.behind))throw Error("Inconsistent identical comparison");
   if(c.complete&&c.base!==c.head&&!c.ahead&&!c.behind)throw Error("Inconsistent distinct comparison");
   const blocker=!c.complete?"incomplete-comparison":c.behind?"non-fast-forward":classification.categories.includes("unknown")?"owner-review-required":null;
   const action=c.base===c.head?"unchanged":blocker?"review":classification.runtimeImpact?"qualify-update":"retain-pin";
   return {id:c.id,url:c.url,base:c.base,head:c.head,ahead:c.ahead,behind:c.behind,complete:c.complete,...classification,blocker,action};
 }).sort((a,b)=>a.id.localeCompare(b.id,"en"));
 const rows=new Map();
 function add(id,level,reason,requirements){
   const r=rows.get(id)||{id,level:"review",reasons:new Set(),gates:new Set()};
   const rank={review:0,validate:1,rebuild:2};
   const upgraded=rank[level]>rank[r.level]||!rows.has(id);
   if(upgraded)r.level=level;
   r.reasons.add(reason);for(const gate of requirements)r.gates.add(gate);rows.set(id,r);return upgraded;
 }
 const queue=[],queued=new Set();
 function enqueue(id){if(!queued.has(id)){queued.add(id);queue.push(id);}}
 for(const c of changes){
   if(c.action==="unchanged")continue;
   const uncertain=!!c.blocker;
   const impact=c.runtimeImpact||uncertain;
   add(c.id,impact?"rebuild":c.verificationOnly?"validate":"review","direct:"+c.categories.join("+"),uncertain?unique([...c.gates,...gates.unknown]):c.gates);
   if(impact)enqueue(c.id);
 }
 for(let i=0;i<queue.length;i++){
   const from=queue[i];
   for(const e of graph.edges.filter(e=>e.from===from)){
     const level=propagating.has(e.lane)?"rebuild":"validate";
     add(e.to,level,from+":"+e.lane,laneGates[e.lane]);
     if(level==="rebuild")enqueue(e.to);
   }
 }
 const affected=[...rows.values()].map(r=>({id:r.id,level:r.level,reasons:unique(r.reasons),gates:unique(r.gates)})).sort((a,b)=>a.id.localeCompare(b.id,"en"));
 const rebuild=affected.filter(x=>x.level==="rebuild").map(x=>x.id);
 const blockers=changes.filter(c=>c.blocker).map(c=>({id:c.id,reason:c.blocker}));
 if(graph.qualification!=="rollout-reviewed")blockers.push({id:null,reason:"authoritative-rollout-graph-not-reviewed"});
 return {schemaVersion:1,qualification:graph.qualification,graphSha256:digest(graph),sourceLockSha256:digest(lock),
   changes,affected,rebuildGroups:groupsFor(graph,rebuild),excluded:graph.nodes.filter(id=>!rows.has(id)),
   blockers,applicationAllowed:false};
}
