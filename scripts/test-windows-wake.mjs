// No personal Windows profile, default browser, cloud request or real key.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {generateKeyPairSync,sign,randomUUID} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {readFile} from 'node:fs/promises';
if(process.platform!=='win32'){console.log('Windows IPC test requires Windows');process.exit(0);}
const dir=await mkdtemp(join(tmpdir(),'polaris-wake-test-'));
process.env.POLARIS_MCP_RUNTIME_DIR=dir;
const {wakeSetting,wakeBinding}=await import('./wake-setting.mjs');
const {startHost}=await import('./stdio.mjs');
const {windowsClient}=await import('./windows-client.mjs');
const {connectExistingHost}=await import('./shared-session.mjs');
const {SITE_ORIGIN,CLIENT_VERSION}=await import('./session-relay.mjs');
const launcher=fileURLToPath(new URL('./start.cmd',import.meta.url));
const {privateKey,publicKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
const public_key=publicKey.export({format:'der',type:'spki'}).subarray(-65).toString('base64');
const subject={email:'viewer@example.test',subject:'test-account'};
const binding=wakeBinding(SITE_ORIGIN,subject,public_key);
const tools=['polaris_source_status','polaris_catalog','polaris_query','test_reader'].map(name=>({name,inputSchema:{type:'object'}}));
const source=tools[0].name;
const stop=new AbortController(),listening=Promise.withResolvers();
let opens=0,proofs=0,first=Promise.withResolvers();
// Exercise the absent-host branch with an isolated host launch. No test
// should invoke the default browser on a user's desktop.
const coldStop=new AbortController();
let coldHost,starts=0;
const bootstrap=JSON.parse(await readFile(new URL('../tool-catalog.json',import.meta.url))).tools;
const cold=windowsClient(bootstrap,()=>{},async()=>{
 starts++;
 const gate=Promise.withResolvers();
 coldHost=startHost({open:async()=>{throw Error('test browser unavailable');}},
  {signal:coldStop.signal,onListening:gate.resolve});
 await gate.promise;
 return connectExistingHost();
});
const coldCall=name=>cold.call({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:{}}},coldStop.signal);
try{
 await assert.rejects(coldCall(source),e=>e.pairingState==='unpaired');
 assert.ok(wakeSetting.set(binding));
 assert.equal((await cold.list()).tools.length,3);
 await assert.rejects(coldCall('polaris_query'),e=>e.pairingState==='unpaired');
 assert.equal(starts,0);
 const failures=await Promise.all([coldCall(source),coldCall(source)]);
 assert.equal(starts,1);
 for(const reply of failures){
  assert.equal(reply.result.structuredContent.pairing_state,'wake_unconfirmed');
  assert.equal(reply.result.structuredContent.not_started,true);
 }
 assert.equal(wakeSetting.get(),null);
 console.log('PASS absent host starts once only for opted-in source calls, failed launch disarms.');
}finally{cold.close();coldStop.abort();await coldHost;}
const host=startHost({open:async url=>{opens++;first.resolve(url);},deviceProof:async msg=>{
  proofs++;return {public_key,signature:sign('sha256',msg,{key:privateKey,dsaEncoding:'ieee-p1363'}).toString('base64')};
},wakeWaitMs:3500},{signal:stop.signal,onListening:listening.resolve});
await listening.promise;
const child=spawn('cmd.exe',['/d','/s','/c','"'+launcher+'"'],{
 stdio:['pipe','pipe','ignore'],windowsHide:true,windowsVerbatimArguments:true,
});
const pending=new Map(),exit=once(child,'exit');
const lines=createInterface({input:child.stdout});
lines.on('line',line=>{const r=JSON.parse(line);pending.get(r.id)?.(r);});
let counter=0;
const request=(method,params={})=>new Promise((resolve,reject)=>{
 const id=++counter;
 const timer=setTimeout(()=>reject(Error('IPC deadline')),8000);
 pending.set(id,r=>{clearTimeout(timer);pending.delete(id);resolve(r.result);});
 child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n');
});
const call=name=>request('tools/call',{name,arguments:{}});
try{
 assert.equal(wakeSetting.get(),null);
 const init=await request('initialize',{clientInfo:{name:'codex',version:'1'}});
 assert.equal(init.serverInfo.version,CLIENT_VERSION);
 assert.equal((await call(source)).structuredContent.pairing_state,'unpaired');
 assert.equal(wakeSetting.set(binding),true);
 assert.equal(wakeSetting.set('0'.repeat(64)),false);
 assert.equal(wakeSetting.take('0'.repeat(64)),false);
 assert.equal((await request('tools/list')).tools.length,3);
 assert.equal((await call('polaris_query')).structuredContent.pairing_state,'unpaired');
 assert.equal(opens,0);
 const reads=[call(source),call(source)];
 const url=new URL(await Promise.race([first.promise,delay(5000,null,{ref:false})]));
 assert.equal(url.origin,SITE_ORIGIN);
 const tokens=new URLSearchParams(url.hash.slice(1)),wake_id=tokens.get('wake');
 assert.ok(wake_id);assert.equal(wakeSetting.get(),null);
 const headers={Origin:SITE_ORIGIN,Authorization:'Bearer '+tokens.get('key'),'Content-Type':'application/json'};
 const local=(path,body)=>fetch('http://127.0.0.1:'+tokens.get('port')+path,{headers,
   method:body?'POST':'GET',body:body?JSON.stringify(body):undefined});
 const ready={...subject,protocol:2,concurrent:true,idle_recovery:true,tools,consent_id:randomUUID(),wake_id};
 assert.equal((await local('/ready',ready)).status,409,'fresh proof required');
 assert.equal((await local('/device-proof',{challenge:'a'.repeat(64),enroll:false})).status,200);
 assert.equal((await local('/ready',{...ready,subject:'other'})).status,409);
 assert.equal((await local('/ready',{...ready,wake_id:randomUUID()})).status,409);
 const response=await local('/ready',ready);
 assert.equal(response.status,200);
 const {resume_id,wake_enabled}=await response.json();
 assert.ok(wake_enabled && resume_id);
 headers['X-Polaris-Pairing']=resume_id;
 assert.equal(wakeSetting.get(),binding);
 assert.equal((await local('/ready',ready)).status,409);
 const seen=new Set();
 while(seen.size<2){
   const {jobs}=await (await local('/poll')).json();
   for(const job of jobs){
     assert.equal(seen.has(job.id),false);seen.add(job.id);
     assert.equal(job.rpc.params.name,source);
     await local('/progress',{id:job.id,stage:'claimed'});
     await local('/result',{id:job.id,status:200,body:{jsonrpc:'2.0',id:job.rpc.id,
       result:{structuredContent:{source_snapshot:'ipc-fixture'}}}});
   }
 }
 for(const r of await Promise.all(reads))assert.equal(r.structuredContent.source_snapshot,'ipc-fixture');
 assert.equal(opens,1);assert.equal(proofs,1);
 assert.equal((await request('tools/list')).tools.length,4);
 assert.equal((await local('/disconnect',{resume_id,forget_wake:true})).status,200);
 assert.equal(wakeSetting.get(),null);
 assert.equal((await call(source)).structuredContent.pairing_state,'unpaired');
 console.log('PASS real Windows cmd launcher and stdio, persistent opt-in, single launch under concurrency, proof + identity required, two replies, disconnect disarmed.');
}finally{
 child.stdin.end();stop.abort();await host;await exit;
 await rm(dir,{recursive:true,force:true});
}
