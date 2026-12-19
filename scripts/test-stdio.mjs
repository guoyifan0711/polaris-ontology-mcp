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
import {Readable} from 'node:stream';

const runtime = await mkdtemp(join(tmpdir(),'polaris-first-pair-'));
process.env.POLARIS_MCP_RUNTIME_DIR = runtime;
const {startHost} = await import('./stdio.mjs');
const {readPipeReplies}=await import('./windows-client.mjs');
// v0.7.1's relay emits Unicode separators verbatim. A received record can
// span multiple chunks, including a separator or emoji split across bytes.
{
  const records=[{id:7,title:'画面\u2028字幕\u2029尾部⭐',name:'保留\\u2028原文',other:'a\r\nb'}, {id:8,caption:'\u0085🌙'}];
  const payload=Buffer.from(records.map(v=>JSON.stringify(v)).join('\r\n')+'\n');
  for (const chunks of [[payload],Array.from(payload,b=>Buffer.of(b))]) {
    const pipe=Readable.from(chunks,{objectMode:false}),read=[];
    readPipeReplies(pipe,x=>read.push(x));
    await once(pipe,'end');
    assert.deepEqual(read,records);
  }
  console.log('PASS legacy relay JSON lines with Unicode separators, partial UTF-8 and literal escapes.');
}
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
  const client={notices, notify(method) {
    child.stdin.write(JSON.stringify({jsonrpc:'2.0',method})+'\n');
  },call(id,method,params) {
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
const bootstrap=['polaris_source_status','polaris_catalog','polaris_query'];
const catalog=async (...options)=>JSON.parse((await promisify(execFile)(process.execPath,
  [entry,'catalog','--json',...options],{windowsHide:true,timeout:8000})).stdout);
const cached=process.platform==='win32' ? start(true) : null;
if (cached) {
  const init=await cached.call(1,'initialize',{clientInfo:{name:'codex-mcp-client'}});
  assert.equal(init.result.capabilities.experimental['codex/tool-catalog-cache'].cacheable,false);
  assert.ok(Buffer.byteLength(init.result.instructions)<=96);
  assert.match(init.result.instructions,/confirmation_url.*亲自.*网页/);
  cached.notify('notifications/initialized');
  cached.notify('notifications/initialized');
  // A warm client has made no tools/list call. One notice invalidates any
  // previous catalog, even if the user's pairing process is gone.
  for (let i=0;i<50 && !cached.notices.length;i++) await delay(40);
  await delay(460);
  assert.deepEqual(cached.notices,['notifications/tools/list_changed']);
  const known=await catalog();
  assert.equal(known.source,'bootstrap_fallback');
  assert.deepEqual(known.names,[...bootstrap].sort());
}
const early=process.platform==='win32' ? start(true) : null;
if (early) {
  await early.call(1,'initialize',{protocolVersion:'2025-11-25'});
  assert.deepEqual((await early.call(2,'tools/list')).result.tools.map(t=>t.name),bootstrap);
  assert.deepEqual(early.notices,[]);
  assert.equal(opened,0);
}
const host=startHost({now:()=>clock,open:async url=>{opened++;firstOpen(url);}}, {signal:stop.signal,onListening:listening});
try {
  await ready;
  const original=start(true), second=start(), probe=start();
  const init=await original.call(1,'initialize',{protocolVersion:'2025-11-25'});
  assert.ok(init.result.capabilities.tools.listChanged);
  assert.equal(init.result.serverInfo.version,'0.7.2');
  assert.match(init.result.instructions,/confirmation_url.*亲自.*网页/);
  const clientsHere=[original,second,probe];
  for(const reply of await Promise.all(clientsHere.map(client=>client.call(2,'tools/list'))))
    assert.deepEqual(reply.result.tools.map(t=>t.name),bootstrap);
  assert.equal(opened,0);
  const pair=()=>promisify(execFile)(process.execPath,[entry,'pair'],{windowsHide:true,timeout:10000});
  const preflight=Promise.all([pair(),pair()]);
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
  let proofs=0;
  while(proofs<2) {
    for (const proof of (await (await local('/poll')).json()).jobs) {
      assert.equal(proof.rpc.params.name,'polaris_source_status');
      await local('/result',{id:proof.id,status:200,body:{jsonrpc:'2.0',id:proof.rpc.id,result:{structuredContent:{source_snapshot:'fixture'}}}});
      proofs++;
    }
  }
  for(const result of await preflight) assert.match(result.stdout,/读回来源快照，已读取当前账号的 26 个工具/);
  if (cached) {
    for(let i=0;i<150 && cached.notices.length<2;i++) await delay(40);
    assert.equal(cached.notices.length,2);
    assert.deepEqual((await cached.call(3,'tools/list')).result.tools.map(t=>t.name),names);
    const summary=await catalog();
    assert.deepEqual(summary,{client_version:'0.7.2',source:'relay',tool_count:26,names:[...names].sort()});
    const spec=await catalog('viewer_tool_0');
    assert.deepEqual(spec.inputSchema,tools[3].inputSchema);
    assert.equal(spec.description,tools[3].description);
    await assert.rejects(catalog('not_visible'),/当前目录没有此工具/);
    assert.equal(opened,1);
    await cached.close();
    console.log('PASS cached initialization without tools/list, passive diagnostic and permission-scoped schema lookup.');
  }
  if (early) {
    // This client listed the public catalog before any relay existed. No call or relist wakes it.
    for (let i=0;i<80 && !early.notices.length;i++) await delay(50);
    assert.deepEqual(early.notices,['notifications/tools/list_changed']);
    assert.deepEqual((await early.call(3,'tools/list')).result.tools.map(t=>t.name),names);
    assert.equal(opened,1);
    await early.close();
    console.log('PASS pre-pair client refreshed its catalog without a call, page launch, or restart.');
  }
  for(const reply of await Promise.all(clientsHere.map(client=>client.call(20,'tools/list'))))
    assert.deepEqual(reply.result.tools.map(tool=>tool.name),names);
  assert.ok(!names.includes('polaris_access_config'));
  await probe.close();
  const result=original.call(4,'tools/call',{name:'polaris_query',arguments:{object_type:'Offer'}});
  const [job]=(await (await local('/poll')).json()).jobs;
  assert.equal(job.rpc.params.name,'polaris_query');
  const body={jsonrpc:'2.0',id:4,result:{structuredContent:{items:[{code:'DEMO-7001'}]}}};
  assert.equal((await local('/result',{id:job.id,status:200,body:{...body,id:job.rpc.id}})).status,200);
  const legacyReply=await result;
  const timing=legacyReply.result._meta.polaris_timing;
  assert.ok(timing.total_ms >= 0 && timing.relay_ms >= 0 && timing.local_queue_ms >= 0 && timing.browser_ms >= 0);
  assert.equal(timing.remote_ms,undefined);
  assert.deepEqual(legacyReply,{...body,result:{...body.result,_meta:{polaris_timing:timing}}});
  assert.equal(opened,1);
  assert.ok(original.notices.includes('notifications/tools/list_changed'));
  console.log('PASS three immediate public catalogs, one explicit pairing, real proof response, and 26 authorized tools after pairing.');
  const updated={...approval,resume_id:headers['X-Polaris-Pairing'],concurrent:true};
  assert.equal((await local('/ready',updated)).status,200);
  // Same request id in different Windows clients, multiple requests on the
  // same pipe, and responses in reverse order must preserve routing and data.
  const submitted=[original,second,original,second].map((client,index)=>
    client.call(30+Math.floor(index/2),'tools/call',{name:'polaris_query',arguments:{index}}));
  const batch=[];
  while (batch.length<4) {
    const jobs=(await (await local('/poll')).json()).jobs;
    assert.ok(jobs.length);
    batch.push(...jobs);
  }
  const overflow=(await original.call(32,'tools/call',{name:'polaris_query'})).result.structuredContent;
  assert.equal(overflow.connection_stage,'waiting_for_capacity');
  assert.equal(overflow.not_started,true);
  assert.equal(overflow.reopen_command,undefined);
  for (const job of batch) {
    assert.equal(job.progress,true);
    assert.equal((await local('/progress',{id:job.id,stage:'claimed'})).status,200);
    assert.equal((await local('/progress',{id:job.id,stage:'processing'})).status,200);
  }
  clock += 41000;
  for (const job of batch.reverse()) {
    const result={structuredContent:job.rpc.params.arguments,_meta:{'polaris/performance':{server_ms:37000,round_trips:2}}};
    const timing={remote_ms:40500,serialize_ms:10,browser_queue_ms:1,admission_ms:-1,release_ms:'not a number',extra:'not included'};
    assert.equal((await local('/result',{id:job.id,status:200,timing,body:{jsonrpc:'2.0',id:job.rpc.id,result}})).status,200);
  }
  for (const [index,reply] of (await Promise.all(submitted)).entries()) {
    assert.equal(reply.id,30+Math.floor(index/2));
    assert.deepEqual(reply.result.structuredContent,{index});
    assert.deepEqual(reply.result._meta['polaris/performance'],{server_ms:37000,round_trips:2});
    const measured=reply.result._meta.polaris_timing;
    assert.deepEqual(measured,{relay_ms:41000,local_queue_ms:0,claim_ms:0,browser_ms:41000,result_receive_ms:0,
      last_stage:'processing',remote_ms:40500,serialize_ms:10,browser_queue_ms:1,server_ms:37000,total_ms:measured.total_ms});
    assert.ok(Number.isInteger(measured.total_ms) && measured.total_ms >= 0);
  }
  assert.equal(opened,1);
  console.log('PASS four requests over two stdio clients, reverse replies, capacity guard and isolated timing metadata.');
  {
  // The real stdio consumer above still uses Node readline. Neither the
  // client-facing stdout nor the relay may split literal separators.
  const post={title:'标题\u2028换行\u2029段落🌟',caption:'保留\\u2028和\u0085\n换行',id:'creator:test'};
  const roundTrip=original.call(36,'tools/call',{name:'polaris_query',arguments:{q:post.title}});
  const [job]=(await (await local('/poll')).json()).jobs;
  assert.equal(job.rpc.params.arguments.q,post.title);
  assert.equal((await local('/progress',{id:job.id,stage:'claimed'})).status,200);
  const output={content:[{type:'text',text:JSON.stringify(post)}],structuredContent:post};
  assert.equal((await local('/result',{id:job.id,status:200,body:{jsonrpc:'2.0',id:job.rpc.id,result:output}})).status,200);
  const seen=await roundTrip;
  assert.equal(seen.id,36);
  assert.deepEqual(seen.result.structuredContent,post);
  assert.deepEqual(JSON.parse(seen.result.content[0].text),post);
  assert.equal((await original.call(37,'ping',{})).id,37);
  console.log('PASS Unicode separator result, structured and textual values, and follow-up request.');
  }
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
  await local('/result',{id:next.id,status:200,body:{...afterRestart,id:next.rpc.id}});
  const recoveredReply=await recovered;
  assert.deepEqual(recoveredReply,{...afterRestart,result:{...afterRestart.result,_meta:{polaris_timing:recoveredReply.result._meta.polaris_timing}}});
  assert.equal(opened,1);
  if (process.platform!=='win32') await reopened.close();
  stop.abort();await host;
  let cold=process.platform==='win32' ? reopened : null;
  if (process.platform==='win32') {
    const missing=(await cold.call(6,'tools/call',{name:'polaris_source_status',arguments:{}})).result.structuredContent;
    assert.equal(missing.pairing_state,'unpaired');
    assert.ok(missing.pair_command.includes(entry));
    assert.deepEqual((await cold.call(7,'ping')).result,{});
    assert.deepEqual((await cold.call(9,'tools/list')).result.tools.map(t=>t.name),bootstrap);
  }

  const newPage=new Promise(resolve=>{firstOpen=resolve;});
  const newHostReady=new Promise(resolve=>{listening=resolve;});
  replacement=startHost({timeoutMs:1800,open:async url=>{opened++;firstOpen(url);}},{signal:replacementStop.signal,onListening:listening});
  await newHostReady;
  cold ??= start();
  assert.deepEqual((await cold.call(2,'tools/list')).result.tools.map(t=>t.name),bootstrap);
  const recovery=pair();
  const params2=new URLSearchParams(new URL(await newPage).hash.slice(1));
  assert.notEqual(params2.get('key'),params.get('key'));
  const freshBase='http://127.0.0.1:'+params2.get('port');
  const freshHeaders={Origin:SITE_ORIGIN,Authorization:'Bearer '+params2.get('key'),'Content-Type':'application/json'};
  assert.equal((await (await fetch(freshBase+'/status',{headers:freshHeaders})).json()).identity,null);
  if (process.platform==='win32') {
    const waiting=(await cold.call(21,'tools/call',{name:'polaris_source_status',arguments:{}})).result.structuredContent;
    assert.equal(waiting.pairing_state,'awaiting_consent');
    assert.ok(waiting.reopen_command.includes(entry));
    assert.ok(waiting.reopen_command.endsWith(' pair --reopen'));
    assert.equal(waiting.reopen_requires_user_request,true);
    assert.equal(opened,2);
  }
  const restoredTools=tools.concat(['viewer_tool_23','viewer_tool_24'].map(name=>({name,inputSchema:{type:'object'}})));
  const grant=await fetch(freshBase+'/ready',{method:'POST',headers:freshHeaders,body:JSON.stringify({...approval,tools:restoredTools,consent_id:crypto.randomUUID()})});
  assert.equal(grant.status,200);
  freshHeaders['X-Polaris-Pairing']=(await grant.json()).resume_id;
  const replyNext=async(field,value)=>{
    const [job]=(await (await fetch(freshBase+'/poll',{headers:freshHeaders})).json()).jobs;
    await fetch(freshBase+'/result',{method:'POST',headers:freshHeaders,body:JSON.stringify({id:job.id,status:200,
      body:{jsonrpc:'2.0',id:job.rpc.id,result:{structuredContent:{[field]:value}}}})});
  };
  await replyNext('source_snapshot','replacement-fixture');
  await recovery;
  assert.deepEqual((await cold.call(3,'tools/list')).result.tools.map(t=>t.name),restoredTools.map(t=>t.name));
  const reread=cold.call(8,'tools/call',{name:'polaris_query',arguments:{object_type:'Offer'}});
  await replyNext('items',[{code:'DEMO-7001'}]);
  assert.equal((await reread).result.structuredContent.items[0].code,'DEMO-7001');
  assert.equal(opened,2);
  if (process.platform==='win32') {
    const missed=(await cold.call(22,'tools/call',{name:'polaris_source_status',arguments:{}})).result.structuredContent;
    assert.equal(missed.code,-32004);assert.equal(missed.not_started,true);
    assert.equal(missed.connection_stage,'waiting_for_poll');assert.equal(missed.pair_command,undefined);
    assert.ok(missed.reopen_command.includes(entry));assert.ok(missed.reopen_command.endsWith(' pair --reopen'));
    assert.equal(missed.reopen_requires_user_request,true);assert.equal(opened,2);
    const previousNotices=cold.notices.length;
    const dispatched=cold.call(23,'tools/call',{name:'viewer_tool_0',arguments:{}});
    const [claimed]=(await (await fetch(freshBase+'/poll',{headers:freshHeaders})).json()).jobs;
    assert.equal(claimed.rpc.params.name,'viewer_tool_0');
    await fetch(freshBase+'/disconnect',{method:'POST',headers:freshHeaders,body:JSON.stringify({resume_id:freshHeaders['X-Polaris-Pairing']})});
    const unknown=(await dispatched).result.structuredContent;
    for (let i=0;i<30 && cold.notices.length===previousNotices;i++) await delay(40);
    assert.ok(cold.notices.length>previousNotices);
    assert.deepEqual((await cold.call(24,'tools/list')).result.tools.map(t=>t.name),bootstrap);
    const reduced=await catalog();
    assert.deepEqual(reduced.names,[...bootstrap].sort());
    assert.equal(reduced.source,'bootstrap_relay');
    await assert.rejects(catalog('viewer_tool_0'),/当前目录没有此工具/);
    console.log('PASS replacement granted 28 tools and disconnect restored only 3 public entries.');
    assert.equal(unknown.connection_stage,'waiting_for_result');assert.equal(unknown.outcome_unknown,true);
    assert.equal(unknown.not_started,undefined);assert.equal(unknown.reopen_command,undefined);assert.equal(opened,2);
  }
  console.log('PASS shared page survived client restart and backgrounding; after host replacement the Windows client read the Offer again with one explicit new consent.');
} finally {
  await Promise.all(clients.map(client=>client.close()));
  stop.abort();await host;
  replacementStop.abort();if(replacement) await replacement;
  await rm(runtime,{recursive:true,force:true});
}
