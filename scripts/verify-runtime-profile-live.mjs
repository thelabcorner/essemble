import {readFileSync} from 'node:fs';import {resolve} from 'node:path';import assert from 'node:assert/strict';import {createComToolRunner} from '../../extendscript-toolchain/src/comtool-compat.mjs';
const manifest=JSON.parse(readFileSync('.artifacts/runtime-full.manifest.json'));const path=resolve('.artifacts/runtime-full.jsx').replace(/\\/g,'/');const expected=manifest.libraries.map(x=>[x.id,x.version,x.artifact.sha256,x.activation.global]);
const names=[...new Set([...expected.map(x=>x[3]),'ESON_JSON2','ESPAK','ESPACK','__ESPAK_LIBRARIES__','atob','btoa','JSON','__eshttp_native_v1','__ESPATH_ENTRY__','__ESTIMER_ENTRY__','__ESENV_PERSISTENCE_PROBE_V1__'])];
const COM=createComToolRunner({leaseWaitMs:5000});
const code=[
'var g=$.global,names='+JSON.stringify(names)+',saved=[],i;for(i=0;i<names.length;i++)saved[i]=[Object.prototype.hasOwnProperty.call(g,names[i]),g[names[i]]];var folders=ExternalObject.searchFolders,j=g.JSON,jp=j&&j.parse,js=j&&j.stringify;',
'try{for(i=0;i<names.length;i++)g[names[i]]=void 0;$.evalFile(new File('+JSON.stringify(path)+'));var p=g.ESPAK,e='+JSON.stringify(expected)+',r=[],refs=[],x;',
'for(i=0;i<e.length;i++){x=p.libraryInfo(e[i][0]);r.push({id:e[i][0],version:x&&x.version,ok:!!x&&x.version===e[i][1]&&x.sha256===e[i][2]});refs[i]=g[e[i][3]];}',
'var o={host:app.version,version:p.version,accel:p.config.accel.version,mode:p.mode(),libs:r,base64:g.ESB64.utf8Decode(g.ESB64.utf8Encode("hello"))==="hello",json:g.ESON.parse("{\\"x\\":1}").x===1,uuid:g.ESUUID.validate(g.ESUUID.v4()),crc:g.ESCHARS.crc32("123456789")===3421780262,env:g.ESENV.snapshot().schemaVersion===1,path:g.ESPATH.posix.normalize("/a//b/../c/")==="/a/c/",timer:typeof g.ESTIMER.now()==="number"};',
'$.evalFile(new File('+JSON.stringify(path)+'));o.dedup=true;for(i=0;i<e.length;i++)if(g[e[i][3]]!==refs[i])o.dedup=false;return o;',
'}finally{try{if(g.ESON)g.ESON.disableNativeGate();}catch(e){}try{if(g.ESCHARS)g.ESCHARS.unload();}catch(e){}ExternalObject.searchFolders=folders;for(i=names.length-1;i>=0;i--){try{if(saved[i][0])g[names[i]]=saved[i][1];else delete g[names[i]];}catch(e){}}if(j){j.parse=jp;j.stringify=js;}}'
].join('\n');
try{const r=await COM.run(['eval','--code',code],{timeoutMs:120000});console.log(JSON.stringify(r));assert.ok(r.ok);const x=r.result;assert.equal(x.libs.length,14);assert.ok(x.libs.every(l=>l.ok));assert.equal(x.accel,'3');assert.equal(x.mode,'native');for(const k of ['base64','json','uuid','crc','env','path','timer','dedup'])assert.equal(x[k],true,k);}finally{await COM.close()}
