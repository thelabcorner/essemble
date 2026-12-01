import fs from "node:fs/promises";
import path from "node:path";
import {loadCatalog,rootDir} from "../src/catalog.mjs";
import {auditRolloutGraph} from "../src/rollout-import.mjs";
import {digest} from "../src/impact.mjs";
const args=process.argv.slice(2);
let graphPath=path.resolve(rootDir,"..","agent-skills","es-ecosystem-rollout","references","dependency-graph.json"),json=false,explicit=false;
for(let i=0;i<args.length;i++){
 if(args[i]==="--json"){if(json)throw Error("Duplicate --json");json=true;}
 else if(args[i]==="--graph"){if(explicit||!args[i+1])throw Error("Expected one --graph path");explicit=true;graphPath=path.resolve(args[++i]);}
 else throw Error("Unknown argument: "+args[i]);
}
let bytes;
try{bytes=await fs.readFile(graphPath);}catch(error){
 if(error?.code!=="ENOENT")throw error;
 console.error("rollout graph not found: "+graphPath);
 console.error("Authoritative rollout evidence is unavailable. Catalog impact previews are provisional; portable resolution does not depend on this file.");
 process.exitCode=2;
}
if(bytes){
 const report={...auditRolloutGraph(JSON.parse(bytes.toString("utf8")),await loadCatalog()),source:{path:graphPath,bytes:bytes.length,sha256:digest(bytes)}};
 if(json)console.log(JSON.stringify(report,null,2));
 else if(report.ok)console.log("Rollout import audit passed; independent review still required. Local additions: "+report.localAdditions.length+"; external relationships: "+report.external.length);
 else console.error("Rollout import audit failed:\n"+report.errors.map(e=>"- "+e).join("\n"));
 process.exitCode=report.ok?0:1;
}
