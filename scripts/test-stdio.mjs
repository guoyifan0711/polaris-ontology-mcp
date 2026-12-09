import assert from 'node:assert/strict';
import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createInterface} from 'node:readline';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';

const runtime = await mkdtemp(join(tmpdir(),'polaris-first-pair-'));
process.env.POLARIS_MCP_RUNTIME_DIR = runtime;
const {startHost} = await import('./stdio.mjs');
const {SITE_ORIGIN} = await import('./session-relay.mjs');
const entry = fileURLToPath(new URL('../polaris.mjs',import.meta.url));
const launcher = fileURLToPath(new URL('./start.cmd',import.meta.url));
const clients=[];
function start(useLauncher=false) {
  const windows = useLauncher && process.platform==='win32';
  const child=spawn(windows?'cmd.exe':process.execPath,windows?['/d','/s','/c','"'+launcher+'"']:[entry,'serve'],{
    stdio:['pipe','pipe','pipe'],windowsHide:true,windowsVerbatimArguments:windows,
  });
  const pending=new Map();
  const lines=createInterface({input:child.stdout});
  const notices=[];
  let errors='';
  child.stderr.on('data',chunk=>{ errors+=chunk; });
  lines.on('line',line=>{
    const reply=JSON.parse(line);
    if (reply.method) notices.push(reply.method);
    else pending.get(reply.id)?.(reply);
  });
  const ended=once(child,'exit');
  const client={notices, call(id,method,params) {
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error('stdio timeout: '+errors)),9000);
      pending.set(id,reply=>{ clearTimeout(timer);pending.delete(id);resolve(reply); });
      child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n');
    });
  }, async close() { child.stdin.end(); await ended; }};
  clients.push(client);
  return client;
}

const stop=new AbortController();
const replacementStop=new AbortController();
let replacement;
let opened=0, firstOpen;
const opening=new Promise(resolve=>{firstOpen=resolve;});
let listening;
const ready=new Promise(resolve=>{listening=resolve;});
let clock=Date.now();
const host=startHost({now:()=>clock,open:async url=>{opened++;firstOpen(url);}}, {signal:stop.signal,onListening:listening});
try {
  await ready;
  const original=start(true), second=start(), probe=start();
  const init=await original.call(1,'initialize',{protocolVersion:'2025-11-25'});
  assert.ok(init.result.capabilities.tools.listChanged);
  assert.equal(init.result.serverInfo.version,'0.6.1');
  assert.match(init.result.instructions,/confirmation_url.*亲自.*网页/);
  const lists=[original,second,probe].map(client=>client.call(2,'tools/list'));
  const connectUrl=new URL(await opening);
  const params=new URLSearchParams(connectUrl.hash.slice(1));
  const base='http://127.0.0.1:'+params.get('port');
  const headers={Origin:SITE_ORIGIN,Authorization:'Bearer '+params.get('key'),'Content-Type':'application/json'};
  const local=(path,body)=>fetch(base+path,{method:body?'POST':'GET',headers,body:body?JSON.stringify(body):undefined});
  await delay(60);
  assert.equal(opened,1);
  assert.deepEqual((await original.call(3,'ping')).result,{});
  const names=['polaris_source_status','polaris_catalog','polaris_query',...Array.from({length:23},(_,i)=>'viewer_tool_'+i)];
  const tools=names.map(name=>({name,inputSchema:{type:'object'},description:'示例'.repeat(610)}));
  assert.ok(Buffer.byteLength(JSON.stringify(tools))>93_120);
  const approval={protocol:2,email:'viewer@example.test',subject:'viewer',tools,idle_recovery:true,consent_id:crypto.randomUUID()};
  const accepted=await local('/ready',approval);
  assert.equal(accepted.status,200);
  headers['X-Polaris-Pairing']=(await accepted.json()).resume_id;
  for(const reply of await Promise.all(lists)) assert.deepEqual(reply.result.tools.map(tool=>tool.name),names);
  const preflight=await promisify(execFile)(process.execPath,[entry,'pair'],{windowsHide:true});
  assert.match(preflight.stdout,/26 个工具/);
  assert.match(preflight.stdout,/复用当前活动连接/);
  assert.ok(!names.includes('polaris_access_config'));
  await probe.close();
  const result=original.call(4,'tools/call',{name:'polaris_query',arguments:{object_type:'Offer'}});
  const [job]=(await (await local('/poll')).json()).jobs;
  assert.equal(job.rpc.params.name,'polaris_query');
  const body={jsonrpc:'2.0',id:4,result:{structuredContent:{items:[{code:'DEMO-7001'}]}}};
  assert.equal((await local('/result',{id:job.id,status:200,body})).status,200);
  assert.deepEqual(await result,body);
  assert.equal(opened,1);
  assert.ok(original.notices.includes('notifications/tools/list_changed'));
  console.log('PASS Windows launcher and three stdio clients: one pairing, first list contains 26 tools, original connection can query after a probe exits.');
  await Promise.all([original.close(), second.close()]);
  clock+=8*60_000;
  const reopened=start(true);
  assert.equal((await reopened.call(1,'initialize',{})).result.serverInfo.version,init.result.serverInfo.version);
  assert.equal((await reopened.call(2,'tools/list')).result.tools.length,names.length);
  const recovered=reopened.call(5,'tools/call',{name:'polaris_query',arguments:{object_type:'Offer'}});
  assert.equal((await (await local('/poll')).json()).code,'resume_required');
  assert.equal((await local('/ready',{...approval,resume_id:headers['X-Polaris-Pairing']})).status,200);
  const [next]=(await (await local('/poll')).json()).jobs;
  const afterRestart={...body,id:5};
  await local('/result',{id:next.id,status:200,body:afterRestart});
  assert.deepEqual(await recovered,afterRestart);
  assert.equal(opened,1);
  await reopened.close();
  stop.abort();await host;

  const newPage=new Promise(resolve=>{firstOpen=resolve;});
  const newHostReady=new Promise(resolve=>{listening=resolve;});
  replacement=startHost({open:async url=>{opened++;firstOpen(url);}},{signal:replacementStop.signal,onListening:listening});
  await newHostReady;
  const cold=start();
  const coldList=cold.call(2,'tools/list');
  const params2=new URLSearchParams(new URL(await newPage).hash.slice(1));
  assert.notEqual(params2.get('key'),params.get('key'));
  const freshBase='http://127.0.0.1:'+params2.get('port');
  const freshHeaders={Origin:SITE_ORIGIN,Authorization:'Bearer '+params2.get('key'),'Content-Type':'application/json'};
  assert.equal((await (await fetch(freshBase+'/status',{headers:freshHeaders})).json()).identity,null);
  const grant=await fetch(freshBase+'/ready',{method:'POST',headers:freshHeaders,body:JSON.stringify({...approval,consent_id:crypto.randomUUID()})});
  assert.equal(grant.status,200);
  assert.equal((await coldList).result.tools.length,names.length);
  assert.equal(opened,2);
  console.log('PASS all stdio clients restarted with a retained host, one original consent and one business read. A replacement host required one new consent.');
} finally {
  await Promise.all(clients.map(client=>client.close()));
  stop.abort();await host;
  replacementStop.abort();if(replacement) await replacement;
  await rm(runtime,{recursive:true,force:true});
}
