// Release gate: actual standalone package, independently installed tools,
 // no component checkout, no inherited tool roots, empty consumer cache.
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,writeFileSync,mkdirSync,existsSync,rmSync,copyFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync,spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
const root=dirname(dirname(fileURLToPath(import.meta.url))),lock=JSON.parse(readFileSync(join(root,'essemble.lock.json'))),profile=JSON.parse(readFileSync(join(root,'profiles/runtime.json')));
const tmp=mkdtempSync(join(tmpdir(),'essemble-release-')),consumer=join(tmp,'consumer'),install=join(tmp,'installation');
const npm=process.env.npm_execpath||join(dirname(process.execPath),'node_modules','npm','bin','npm-cli.js');
const hash=p=>createHash('sha256').update(readFileSync(p)).digest('hex');
const env={...process.env};
for(const k of Object.keys(env))if(/^(ESPACK_ROOT|ESTC_ROOT|COMTOOL_ROOT|COMTOOL_NODE_SDK_PATH|COMTOOL_SDK_PATH|NODE_PATH)$/i.test(k))delete env[k];
const run=(args,cwd=consumer,extra={})=>execFileSync(process.execPath,args,{cwd,env:{...env,...extra},encoding:'utf8',timeout:180000,maxBuffer:16*1024*1024});
try{
 mkdirSync(consumer);mkdirSync(install);
 const packed=JSON.parse(run([npm,'pack','--ignore-scripts','--json','--pack-destination',tmp],root))[0];
 assert.ok(!packed.files.some(f=>f.path.startsWith('components/')||f.path.startsWith('.artifacts/')));
 const deps={essemble:'file:'+join(tmp,packed.filename).replace(/\\/g,'/')};
 for(const [id,name] of [['espack','espack'],['estc','extendscript-toolchain']]){
   const c=lock.components[id],slug=c.url.replace('https://github.com/','').replace(/\.git$/,'');
   deps[name]='https://codeload.github.com/'+slug+'/tar.gz/'+c.revision;
 }
 writeFileSync(join(install,'package.json'),JSON.stringify({private:true,dependencies:deps}));
 run([npm,'install','--ignore-scripts','--no-audit','--no-fund'],install);
 const installed=join(install,'node_modules','essemble'),bin=join(installed,'bin','essemble.mjs');
 assert.ok(!existsSync(join(installed,'components')));
 // The shipped registry must contain exactly the source lock that was audited.
 assert.deepEqual(JSON.parse(readFileSync(join(installed,'essemble.lock.json'))),lock);
 assert.deepEqual(JSON.parse(readFileSync(join(installed,'registry/catalog.json'))),JSON.parse(readFileSync(join(root,'registry/catalog.json'))));
 assert.ok(!existsSync(join(consumer,'.artifacts')));
 const tools={ESPACK_ROOT:join(install,'node_modules','espack'),ESTC_ROOT:join(install,'node_modules','extendscript-toolchain')};
 const invoke=(...args)=>run([bin,...args],consumer,tools);
 const start=Date.now();
 const receipt=JSON.parse(invoke('build','--use',profile.selection.join(','),'--target','illustrator-win-x64','--name','runtime-full','--out','dist/runtime.jsx','--manifest-out','dist/runtime.manifest.json','--receipt','dist/runtime.receipt.json','--json'));
 assert.equal(receipt.resolved.libraries.length,14);
 assert.deepEqual(receipt.resolved.libraries.map(x=>x.id).sort(),profile.selection.slice().sort());
 for(const lib of receipt.resolved.libraries)assert.equal(lib.version,lock.components[lib.id].release.version);
 const verify=JSON.parse(invoke('verify','dist/runtime.receipt.json','--rebuild','--json'));
 const before=hash(join(consumer,'dist/runtime.jsx'));
 const manifestBefore=hash(join(consumer,'dist/runtime.manifest.json'));
 invoke('build','--use',profile.selection.slice().reverse().join(','),'--target','illustrator-win-x64','--name','runtime-full','--out','dist/runtime.jsx','--manifest-out','dist/runtime.manifest.json','--receipt','dist/runtime.receipt.json','--json');
 assert.equal(hash(join(consumer,'dist/runtime.jsx')),before);
 assert.equal(hash(join(consumer,'dist/runtime.manifest.json')),manifestBefore);
 const bundle=join(consumer,'dist/runtime.jsx');const bytes=readFileSync(bundle);
 writeFileSync(bundle,Buffer.concat([bytes,Buffer.from('\n// tampered\n')]));
 const bad=spawnSync(process.execPath,[bin,'verify','dist/runtime.receipt.json','--rebuild'],{cwd:consumer,env:{...env,...tools},encoding:'utf8',timeout:180000});
 assert.notEqual(bad.status,0);assert.match(bad.stderr,/sha256|digest|hash|mismatch|drift/i);writeFileSync(bundle,bytes);
 invoke('verify','dist/runtime.receipt.json','--rebuild');
 const evidence={schema:1,version:JSON.parse(readFileSync(join(installed,'package.json'))).version,sourceCommit:execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim(),nodeVersion:process.version,packageBytes:packed.size,packageSha256:hash(join(tmp,packed.filename)),libraries:receipt.resolved.libraries.map(x=>({id:x.id,version:x.version,sha256:x.artifact.sha256})),bundleBytes:bytes.length,bundleSha256:before,manifestSha256:hash(join(consumer,'dist/runtime.manifest.json')),elapsedMs:Date.now()-start,cleanCache:true,noComponentSources:true,installedLockVerified:true,lockSha256:hash(join(installed,'essemble.lock.json')),sourcePins:Object.fromEntries(Object.entries(lock.components).filter(([,c])=>c.sourceType==='git').map(([id,c])=>[id,c.revision])),rebuildVerified:true,permutationVerified:true,tamperRejected:true,checkCount:verify.checks?.length??null};
 const out=resolve(root,'.artifacts','portable-release');mkdirSync(out,{recursive:true});copyFileSync(join(tmp,packed.filename),join(out,packed.filename));writeFileSync(join(out,'evidence.json'),JSON.stringify(evidence,null,2)+'\n');copyFileSync(join(consumer,'dist/runtime.jsx'),join(out,'runtime.jsx'));copyFileSync(join(consumer,'dist/runtime.manifest.json'),join(out,'runtime.manifest.json'));
 console.log(JSON.stringify(evidence,null,2));
}finally{rmSync(tmp,{recursive:true,force:true});}
