import test from "node:test";
import assert from "node:assert/strict";
import {classifyChanges,catalogImpactGraph,planImpact,validateImpactGraph,digest} from "../src/impact.mjs";
import {loadCatalog,loadLock} from "../src/catalog.mjs";
const A="a".repeat(40),B="b".repeat(40);
const change=(path,more={})=>({path,status:"M",oldMode:"100644",newMode:"100644",...more});
const row=(id,changes,more={})=>({id,url:"https://github.com/thelabcorner/"+id+".git",base:A,head:B,ahead:1,behind:0,complete:true,changes,...more});
const edge=(from,to,lane)=>({from,to,lane,evidence:"synthetic fixture"});
const nodes=["a","b","c","d","e","f","g","h","i","j"];
const edges=[edge("a","b","compose"),edge("b","a","compose"),edge("b","c","build"),
  edge("c","d","runtime"),edge("a","e","validation"),edge("e","f","build"),
  edge("a","g","benchmark"),edge("a","h","optionalRuntime"),edge("h","i","integration")];
const graph={qualification:"synthetic-test",nodes,edges};
const lock={components:Object.fromEntries(nodes.map(id=>[id,{sourceType:"git",revision:A,url:"https://github.com/thelabcorner/"+id+".git"}]))};
test("path classifier separates documentation, verification, build, ABI, runtime and packaging",()=>{
 const examples=[
 ["README.md","documentation"],["docs/guide.md","documentation"],["tests/runner.c","verification"],
 ["sdk/node/test/types-smoke.ts","verification"],["benchmarks/native.c","verification"],
 ["scripts/build.mjs","build-toolchain"],["CMakeLists.txt","build-toolchain"],[".github/workflows/ci.yml","build-toolchain"],
 ["src/runtime.ts","runtime-api"],["sdk/node/index.d.ts","runtime-api"],
 ["src/foo.c","abi-native"],["include/vipc.h","abi-native"],["native/tool.cpp","abi-native"],
 ["package-lock.json","dependency-packaging"],["src/Thing.csproj","dependency-packaging"],
 ["protocol/operation-registry.json","dependency-packaging"],["dist/X.manifest.json","dependency-packaging"],
 ["LICENSE","dependency-packaging"],[".gitmodules","dependency-packaging"],
 ["misc/opaque.dat","unknown"],["AGENTS.md","unknown"],["docs/AGENTS.md","unknown"]
 ];
 for(const [path,expected] of examples)assert.equal(classifyChanges([change(path)]).files[0].category,expected,path);
 for(const x of [change("README.md",{newMode:"100755"}),change("README.md",{status:"T",newMode:"120000"})])assert.equal(classifyChanges([x]).files[0].category,"unknown");
 assert.equal(classifyChanges([change("deps/esabi",{oldMode:"160000",newMode:"160000"})]).files[0].category,"dependency-packaging");
 for(const x of [change("../README.md"),change("x",{status:"R100"}),change("x",{oldMode:"000000"}),change("x",{status:"A"})])assert.throws(()=>classifyChanges([x]),/Git change/);
 assert.throws(()=>classifyChanges([change("x"),change("x")]),/Duplicate/);
});
test("documentation-only and verification-only changes do not trigger downstream release rebuilds",()=>{
 const r=planImpact(graph,lock,[row("a",[change("README.md")]),row("j",[change("tests/native.c")])]);
 assert.deepEqual(r.affected.map(x=>[x.id,x.level]),[["a","review"],["j","validate"]]);
 assert.deepEqual(r.rebuildGroups,[]);
 assert.ok(r.changes.every(c=>c.action==="retain-pin"));
 assert.equal(r.applicationAllowed,false);
 assert.deepEqual(r.excluded,["b","c","d","e","f","g","h","i"]);
});
test("typed reverse closure preserves SCC and stops at validation/benchmark/optional edges",()=>{
 const r=planImpact(graph,lock,[row("a",[change("include/a.h")])]);
 assert.deepEqual(r.rebuildGroups,[["a","b"],["c"],["d"]]);
 assert.deepEqual(r.affected.map(x=>[x.id,x.level]),[["a","rebuild"],["b","rebuild"],["c","rebuild"],["d","rebuild"],["e","validate"],["g","validate"],["h","validate"]]);
 assert.deepEqual(r.excluded,["f","i","j"]);
 assert.ok(r.affected.find(x=>x.id==="a").gates.includes("native-abi"));
 assert.ok(r.affected.find(x=>x.id==="b").gates.includes("composition-rebuild"));
 assert.ok(r.affected.find(x=>x.id==="e").gates.includes("validation-suite"));
 assert.deepEqual(r,planImpact({...graph,nodes:[...nodes].reverse(),edges:[...edges].reverse()},lock,[row("a",[change("include/a.h")])]));
});
test("unknown changes, incomplete or divergent comparisons and stale pins fail closed",()=>{
 for(const [c,reason] of [[row("a",[change("blob.bin")]),"owner-review-required"],[row("a",[],{complete:false}),"incomplete-comparison"],[row("a",[change("README.md")],{behind:1}),"non-fast-forward"]]){
  const r=planImpact(graph,lock,[c]);
  assert.equal(r.changes[0].action,"review");assert.equal(r.blockers[0].reason,reason);
  assert.ok(r.rebuildGroups.some(g=>g.includes("d")));
  assert.equal(r.applicationAllowed,false);
 }
 assert.throws(()=>planImpact(graph,lock,[row("a",[],{base:B})]),/Stale source pin/);
 assert.throws(()=>planImpact(graph,lock,[row("a",[]),row("a",[])]),/duplicate/);
 assert.throws(()=>validateImpactGraph({...graph,edges:[...edges,edges[0]]}),/duplicate/);
 assert.throws(()=>validateImpactGraph({...graph,edges:[edge("a","missing","runtime")]}),/Unknown/);
 assert.throws(()=>validateImpactGraph({...graph,edges:[edge("a","b","mystery")]}),/Unknown/);
});
test("catalog fallback remains provisional and preserves the real ESB64/ESPACK construction SCC",async()=>{
 const catalog=await loadCatalog(),realLock=await loadLock(),g=catalogImpactGraph(catalog);
 const pin=realLock.components.esabi,r=planImpact(g,realLock,[{...row("esabi",[change("include/esabi/externalobject.h")]),base:pin.revision,url:pin.url}]);
 assert.equal(r.qualification,"catalog-provisional");
 assert.ok(r.rebuildGroups.some(group=>group.join(",")==="esb64,espack"));
 assert.ok(r.affected.some(x=>x.id==="esdb"&&x.level==="rebuild"));
 assert.ok(r.affected.some(x=>x.id==="esuuid"&&x.level==="rebuild"));
 assert.ok(r.blockers.some(b=>b.reason==="authoritative-rollout-graph-not-reviewed"));
 assert.ok(!g.edges.some(e=>e.from==="esrand"&&e.to==="esuuid"&&e.lane==="optionalRuntime"));
});
