import fs from "node:fs/promises";
import {loadCatalog,loadLock,rootDir} from "../src/catalog.mjs";
import {catalogImpactGraph,planImpact,digest} from "../src/impact.mjs";
import {collectComparison,readGit} from "../src/impact-git.mjs";
const args=process.argv.slice(2);
let ids=null,historical=false;
for(let i=0;i<args.length;i++){
 if(args[i]==="--historical"){if(historical)throw Error("Duplicate --historical");historical=true;}
 else if(args[i]==="--only"){if(ids||!args[i+1])throw Error("Expected one --only list");ids=args[++i].split(",");}
 else throw Error("Unknown argument: "+args[i]);
}
const catalog=await loadCatalog(),lock=historical?JSON.parse(readGit(rootDir,["show","HEAD:essemble.lock.json"])):await loadLock();
const available=Object.entries(lock.components).filter(([,pin])=>pin.sourceType==="git").map(([id])=>id);
ids??=available;
if(!ids.length||new Set(ids).size!==ids.length||ids.some(id=>!available.includes(id)))throw Error("Unknown/duplicate Git component in --only");
const supplemental=[
 {from:"vector-ipc",to:"comtool",lane:"integration",evidence:"COMTool@24d89f21bb1dece47abe2ea87891cf23d49611c0 scripts/release.ps1:618-629 and scripts/verify-package.ps1:263-269 (packaged VectorIPC helper; intermediate AIPDebug dependency needs owner review)"}
];
const graph=catalogImpactGraph(catalog,supplemental),comparisons=ids.map(id=>collectComparison(rootDir,catalog,lock,id));
const plan=planImpact(graph,lock,comparisons);
console.log(JSON.stringify({schemaVersion:1,mode:"read-only",historical,baseFramework:readGit(rootDir,["rev-parse","HEAD"]).trim(),
 graphSource:{qualification:graph.qualification,catalogSha256:digest(catalog),missing:"../agent-skills/es-ecosystem-rollout/references/dependency-graph.json",supplemental},comparisons,plan},null,2));