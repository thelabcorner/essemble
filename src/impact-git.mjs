// Read-only comparison collector. Exact local remote-tracking snapshots,
// not a claim that a mutable branch has just been fetched.
import fs from "node:fs";
import path from "node:path";
import {execFileSync} from "node:child_process";
import {classifyChanges,digest} from "./impact.mjs";
const SHA=/^[0-9a-f]{40}$/;
const ID=/^[a-z0-9][a-z0-9-]*$/;
const clean=value=>value.replace(/\\/g,"/");
export function parseRawDiff(raw){
 const tokens=raw.split("\0");
 if(tokens.pop()!=="")throw Error("Truncated NUL-terminated Git diff");
 const changes=[];
 for(let i=0;i<tokens.length;i+=2){
   const m=/^:(\d{6}) (\d{6}) ([0-9a-f]{40}) ([0-9a-f]{40}) ([ADMT])$/.exec(tokens[i]);
   if(!m||typeof tokens[i+1]!=="string")throw Error("Unsupported raw Git change");
   const [,oldMode,newMode,oldObject,newObject,status]=m;
   if((oldMode==="000000")!==/^0{40}$/.test(oldObject)||(newMode==="000000")!==/^0{40}$/.test(newObject))throw Error("Inconsistent raw Git object identity");
   changes.push({path:tokens[i+1],status,oldMode,newMode,oldObject,newObject});
 }
 classifyChanges(changes); // fail closed on malformed paths, status or duplicates
 return changes;
}
export function readGit(cwd,args,encoding="utf8"){
 const env={...process.env,GIT_TERMINAL_PROMPT:"0",GIT_NO_REPLACE_OBJECTS:"1"};
 for(const name of ["GIT_DIR","GIT_WORK_TREE","GIT_COMMON_DIR","GIT_INDEX_FILE","GIT_OBJECT_DIRECTORY","GIT_ALTERNATE_OBJECT_DIRECTORIES","GIT_SHALLOW_FILE"])delete env[name];
 return execFileSync("git",["--no-optional-locks",...args],{
    cwd,encoding,timeout:30000,maxBuffer:8*1024*1024,
   stdio:["ignore","pipe","pipe"],env
 });
}
function canonical(file){const p=clean(fs.realpathSync.native(file));return process.platform==="win32"?p.toLowerCase():p;}
export function inspectComponent(root,catalog,lock,id){
 if(!ID.test(id))throw Error("Invalid component id");
 const matches=catalog.components.filter(c=>c.id===id);
 const pin=lock.components[id],c=matches[0];
 if(matches.length!==1||c?.source?.type!=="git"||pin?.sourceType!=="git"||!SHA.test(pin.revision)||
    c.source.url!==pin.url||c.source.path!=="components/"+id)throw Error("Invalid Git component pin: "+id);
 const dir=path.resolve(root,c.source.path),rootReal=canonical(root);
 if(canonical(dir)!==rootReal+"/components/"+id)throw Error("Component checkout escapes its canonical location: "+id);
 const git=args=>readGit(dir,args);
 const top=git(["rev-parse","--show-toplevel"]).trim();
 if(canonical(top)!==canonical(dir))throw Error("Not an independent Git checkout: "+id+" ("+canonical(top)+" vs "+canonical(dir)+")");
 if(git(["remote","get-url","origin"]).trim()!==pin.url)throw Error("Unexpected origin: "+id);
 const head=git(["rev-parse","--verify","HEAD^{commit}"]).trim();
 const status=git(["status","--porcelain=v1","-z","--untracked-files=all","--ignore-submodules=none"]);
 if(!SHA.test(head))throw Error("Invalid HEAD: "+id);
 return {id,head,dirty:!!status,statusSha256:digest(status),directory:dir};
}
export function collectComparison(root,catalog,lock,id,explicitHead){
 const state=inspectComponent(root,catalog,lock,id),pin=lock.components[id];
 const git=args=>readGit(state.directory,args),base=pin.revision;
 if(git(["rev-parse","--is-shallow-repository"]).trim()!=="false")throw Error("Incomplete shallow comparison history: "+id);
 if(explicitHead!==undefined&&!SHA.test(explicitHead))throw Error("Comparison head must be exact commit");
 if(typeof pin.branch!=="string"||!/^[a-zA-Z0-9][a-zA-Z0-9._/-]*$/.test(pin.branch))throw Error("Invalid branch");
 const ref=explicitHead??"refs/remotes/origin/"+pin.branch;
 const head=git(["rev-parse","--verify",ref+"^{commit}"]).trim();
 if(!SHA.test(head)||explicitHead!==undefined&&head!==explicitHead)throw Error("Invalid comparison commit: "+id);
 if(git(["rev-parse","--verify",base+"^{commit}"]).trim()!==base)throw Error("Missing exact base commit: "+id);
 const count=git(["rev-list","--left-right","--count",base+"..."+head]).trim().split(/\s+/).map(Number);
 if(count.length!==2||count.some(n=>!Number.isSafeInteger(n)||n<0))throw Error("Invalid ancestry count: "+id);
 const raw=git(["diff","--raw","--no-abbrev","--no-renames","--no-ext-diff","--no-textconv","--ignore-submodules=none","-z",base,head,"--"]);
 return {id,url:pin.url,base,head,behind:count[0],ahead:count[1],complete:true,
   changes:parseRawDiff(raw),evidence:{kind:explicitHead?"exact-local-commit":"local-remote-tracking-snapshot",ref,rawSha256:digest(raw)},
   checkout:{head:state.head,dirty:state.dirty,statusSha256:state.statusSha256}};
}