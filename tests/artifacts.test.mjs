import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {artifactDigest,cachedArtifactPath,cacheManifestArtifact,ensureCachedManifest,discoverReleaseManifests} from '../src/artifacts.mjs';
const withTemp=async fn=>{const dir=await fs.mkdtemp(path.join(os.tmpdir(),'essemble-cache-'));try{await fn(dir)}finally{await fs.rm(dir,{recursive:true,force:true})}};
const fixture=()=>{const bytes=Buffer.from('{"test":"'+ 'x'.repeat(2**18)+'"}');return {name:'test.manifest.json',url:'https://example.invalid/manifest',sha256:artifactDigest(bytes),bytes:bytes.length,_bytes:bytes}};
test('content addressed keys cannot traverse cache directories',()=>{
 for(const key of ['../x','a'.repeat(63),'A'.repeat(64),'a'.repeat(63)+'/'])assert.throws(()=>cachedArtifactPath('.',key),/Invalid content-addressed/);
 assert.throws(()=>cachedArtifactPath('.','a'.repeat(64),'/../../x'),/Invalid content-addressed/);
});
test('concurrent cache publication never exposes a partial manifest',async()=>withTemp(async root=>{
 const a=fixture(),file=cachedArtifactPath(root,a.sha256);let stop=false,reads=0;
 const reader=(async()=>{while(!stop){try{const b=await fs.readFile(file);assert.deepEqual(b,a._bytes);reads++}catch(e){if(e.code!=='ENOENT')throw e;}await new Promise(r=>setImmediate(r));}})();
 try{const results=await Promise.all(Array.from({length:32},()=>cacheManifestArtifact(root,a)));assert.ok(results.every(p=>p===file));assert.deepEqual(await fs.readFile(file),a._bytes);await new Promise(r=>setTimeout(r,15));}
 finally{stop=true;await reader;}
 assert.ok(reads>0);assert.deepEqual(await fs.readdir(path.dirname(file)),[path.basename(file)]);
}));
test('cache refuses corrupt existing object and size drift without replacing bytes',async()=>withTemp(async root=>{
 const a=fixture(),file=await cacheManifestArtifact(root,a);await fs.writeFile(file,'corrupt');
 await assert.rejects(cacheManifestArtifact(root,a),/Cached artifact mismatch/);
 await assert.rejects(ensureCachedManifest(root,a),/Cached artifact mismatch/);
 assert.equal(await fs.readFile(file,'utf8'),'corrupt');
 await fs.unlink(file);await assert.rejects(cacheManifestArtifact(root,{...a,bytes:a.bytes+1}),/Downloaded artifact mismatch/);
 await assert.rejects(fs.stat(file),{code:'ENOENT'});
}));
test('fallback cache copies valid bytes atomically and rejects corrupt fallback',async()=>withTemp(async root=>{
 const a=fixture(),fallback=path.join(root,'fallback'),consumer=path.join(root,'consumer');await fs.mkdir(fallback);await fs.mkdir(consumer);
 const source=await cacheManifestArtifact(fallback,a);const destination=await ensureCachedManifest(consumer,a,{fallbackRoot:fallback});
 assert.deepEqual(await fs.readFile(destination),a._bytes);
 await fs.unlink(destination);await fs.writeFile(source,'bad');
 await assert.rejects(ensureCachedManifest(consumer,a,{fallbackRoot:fallback}),/Cached artifact mismatch/);
}));
test('pre-existing cache directory junction cannot redirect writes',async()=>withTemp(async root=>{
 const a=fixture(),outside=path.join(root,'outside');await fs.mkdir(outside);
 await fs.symlink(outside,path.join(root,'.artifacts'),process.platform==='win32'?'junction':'dir');
 await assert.rejects(cacheManifestArtifact(root,a),/Cache directory is not a real directory/);
 assert.deepEqual(await fs.readdir(outside),[]);
}));
test('release discovery checks metadata, tag identity, root provenance and token scope',async()=>{
 const oldFetch=globalThis.fetch,oldToken=process.env.GITHUB_TOKEN;
 process.env.GITHUB_TOKEN='synthetic-test-token';
 const commit='a'.repeat(40),component={id:'demo',source:{type:'git',url:'https://github.com/example/demo.git'}};
 const manifest={version:2,composer:{name:'espack',version:'0.5.1'},entries:[{id:'demo',range:'=1.0.0'}],libraries:[{id:'demo',version:'1.0.0',provenance:{commit,repository:component.source.url}}]};
 const assetUrl='https://github.com/example/demo/releases/download/v1.0.0/demo.manifest.json';
 let tag='v1.0.0',mutateAsset=a=>a,mutateManifest=m=>m;
 const json=x=>new Response(JSON.stringify(x));
 globalThis.fetch=async(url,opts)=>{
   const api=new URL(url).origin==='https://api.github.com';
   assert.equal(opts.headers.Authorization,api?'Bearer synthetic-test-token':undefined);
   const body=JSON.stringify(mutateManifest(structuredClone(manifest))),a={name:'demo.manifest.json',browser_download_url:assetUrl,size:Buffer.byteLength(body),digest:'sha256:'+artifactDigest(body)};
   if(url.includes('/releases/tags/'))return json({tag_name:tag,assets:[mutateAsset(a)]});
   if(url.includes('/git/ref/tags/'))return json({object:{type:'commit',sha:commit}});
   assert.equal(url,assetUrl);return new Response(body);
 };
 try{
   const discover=()=>discoverReleaseManifests('.',component,{version:'1.0.0'});
   const good=await discover();assert.equal(good.tagCommit,commit);assert.equal(good.manifests.length,1);
   mutateAsset=a=>({...a,digest:'sha256:'+'0'.repeat(64)});await assert.rejects(discover(),/digest mismatch/);
   mutateAsset=a=>({...a,size:a.size+1});await assert.rejects(discover(),/size mismatch/);
   mutateAsset=a=>a;mutateManifest=m=>{m.libraries[0].version='1.0.1';return m};await assert.rejects(discover(),/provenance mismatch/);
   mutateManifest=m=>{m.libraries[0].provenance.commit='b'.repeat(40);return m};await assert.rejects(discover(),/provenance mismatch/);
   mutateManifest=m=>{m.libraries[0].provenance.repository='https://github.com/other/demo.git';return m};await assert.rejects(discover(),/provenance mismatch/);
   mutateManifest=m=>m;tag='v1.0.1';await assert.rejects(discover(),/tag mismatch/);
 }finally{globalThis.fetch=oldFetch;if(oldToken===undefined)delete process.env.GITHUB_TOKEN;else process.env.GITHUB_TOKEN=oldToken;}
});
