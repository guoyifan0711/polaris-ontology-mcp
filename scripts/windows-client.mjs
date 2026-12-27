import {fileURLToPath} from 'node:url';
import {connectExistingHost,connectHost} from './shared-session.mjs';
import {wakeSetting} from './wake-setting.mjs';
import {pipeCallTimeout} from './session-relay.mjs';

const psQuote = value => "'" + value.replaceAll("'", "''") + "'";
const pairEntry = fileURLToPath(new URL('../polaris.mjs',import.meta.url));
const pairCommand = '& ' + psQuote(process.execPath) + ' ' + psQuote(pairEntry) + ' pair';

// MCP uses a single LF as its record delimiter. readline also splits at
// U+2028 and U+2029, both legal inside JSON data from a running older host.
// Decode UTF-8 across chunks before parsing complete records.
export function readPipeReplies(socket,onReply) {
  let rest='';
  socket.setEncoding('utf8');
  socket.on('data',chunk=>{
    let start=0,lf;
    while ((lf=chunk.indexOf('\n',start))!==-1) {
      const line=rest+chunk.slice(start,lf);
      rest='';
      start=lf+1;
      let reply;
      try { reply=JSON.parse(line); } catch { socket.destroy(); return; }
      onReply(reply);
    }
    rest+=chunk.slice(start);
  });
}

function needsPair() {
  return Object.assign(new Error('请让 Agent 在当前用户的本机终端运行一次 ' + pairCommand +
    '。保留 Polaris 连接页，若页面提示，再点击“连接本机 Agent”。连接完成后在原聊天重试。'), {code:-32001,pairCommand,pairingState:'unpaired'});
}

function interrupted(method) {
  return method==='tools/call' ? Object.assign(new Error('本机连接在工具调用期间中断或超时。请先回读原记录，确认执行结果。'),
    {code:-32004,connectionStage:'waiting_for_result'}) : needsPair();
}

// Windows can terminate a client's process tree on refresh. Inventory stays
// passive. An opted-in source check may recreate a missing relay.
export function windowsClient(bootstrap, changed, launch=connectHost) {
  let current, opening, closed=false;
  let initialized=false, published=false, waiting=false, retry, delayMs=200, refreshing;
  function announce() {
    if (closed) return;
    published=true;
    changed();
  }
  function subscribed() {
    waiting=false;
    clearTimeout(retry);
    retry=undefined;
    delayMs=200;
  }
  // A chat may ask for tools before the user's explicit pair process exists.
  // Passively attach to that process, never create a relay or replay a tools/call.
  function watch() {
    if (closed || !waiting || retry) return;
    retry=setTimeout(async()=>{
      retry=undefined;
      if (!waiting || closed) return;
      try {
        const peer=await host();
        if (peer) await refresh(peer);
        // A host that skipped its first list may still hold a different user's
        // catalog. Invalidate it once even if no pairing process exists.
        else if (waiting && !published) announce();
      } catch { /* A later user call reports connection and permission errors. */ }
      watch();
    },delayMs);
    retry.unref();
    delayMs=Math.min(delayMs*2,5000);
  }
  async function refresh(peer) {
    if (!waiting || closed || current!==peer || refreshing===peer) return;
    refreshing=peer;
    try {
      // The relay may already have received consent before initialize subscribed.
      const {result}=await peer.request('tools/list',{});
      if (closed || current!==peer || !waiting || !Array.isArray(result?.tools)) return;
      subscribed();
      if (!published || JSON.stringify(result.tools)!==JSON.stringify(bootstrap)) announce();
    } catch { /* Keep waiting for a healthy local session. */ }
    finally {
      if (refreshing===peer) refreshing=undefined;
      watch();
    }
  }
  async function attach(start=false) {
    const socket=start?await launch():await connectExistingHost();
    if (!socket || closed) { socket?.destroy(); return null; }
    const replies=new Map();
    let serial=0;
    function request(method,params) {
      if (socket.destroyed) throw needsPair();
      const id=++serial;
      return new Promise((resolve,reject) => {
        const timer=setTimeout(()=>{
          replies.delete(id);
          reject(interrupted(method));
          if (method==='initialize') socket.destroy();
        },method==='tools/call' ? pipeCallTimeout(params?.name) : 2000);
        replies.set(id,{resolve,reject,method,timer});
        socket.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n',error=>{ if (error) socket.destroy(); });
      });
    }
    const peer={socket,request};
    socket.on('error',()=>socket.destroy());
    socket.once('close',()=>{
      const attached=current===peer;
      if (attached) current=null;
      for (const {method,reject,timer} of replies.values()) {
        clearTimeout(timer);
        reject(interrupted(method));
      }
      replies.clear();
      if (attached && (published || initialized) && !closed) {
        if (!waiting) announce();
        waiting=true;
        watch();
      }
    });
    readPipeReplies(socket,msg=>{
      if (msg.method==='notifications/tools/list_changed') {
        if (current===peer && !closed) { subscribed();announce(); }
        return;
      }
      const entry=replies.get(msg.id);
      if (entry) { clearTimeout(entry.timer);replies.delete(msg.id);entry.resolve(msg); }
    });
    current=peer;
    try {
      const init=await request('initialize',{protocolVersion:'2025-11-25',clientInfo:{name:'polaris-stdio',version:'1'}});
      if (init.error || closed || socket.destroyed) throw needsPair();
    } catch(error) { socket.destroy();throw error; }
    return peer;
  }
  async function host() {
    if (closed) throw needsPair();
    if (opening) return opening;
    if (current && !current.socket.destroyed) return current;
    opening ??= attach().finally(()=>{opening=null;});
    return opening;
  }
  return {
    initialized() {
      if (initialized || closed) return;
      initialized=true;
      if (published) return;
      // Cached startup can omit tools/list. Subscribe without starting a
      // pairing process. An immediate ordinary list cancels this delayed probe.
      waiting=true;
      watch();
    },
    async list() {
      try {
        const peer=await host();
        if (!peer) throw needsPair();
        const response=await peer.request('tools/list',{});
        if (response.error) throw Object.assign(new Error(response.error.message),{code:response.error.code});
        published=true;
        if (current===peer && !peer.socket.destroyed) subscribed();
        return response.result;
      } catch {
        // A disappearing or inaccessible relay cannot prevent public tool discovery.
        // A real call still reports the specific connection or permission error.
        published=waiting=true;
        watch();
        return {tools:bootstrap};
      }
    },
    async call(rpc,signal) {
      signal.throwIfAborted();
      let peer=await host();
      signal.throwIfAborted();
      if(!peer&&!closed&&process.platform==='win32'&&rpc.params?.name==='polaris_source_status'&&wakeSetting.get()){
        opening??=attach(true).finally(()=>{opening=null;});
        peer=await opening;
        signal.throwIfAborted();
      }
      if (!peer) throw needsPair();
      if (waiting) void refresh(peer);
      const response=await peer.request('tools/call',rpc.params);
      const detail=response.result?.isError && response.result.structuredContent;
      if (detail?.pairing_state==='unpaired') throw needsPair();
      if (detail?.pairing_state==='wake_unconfirmed')return {...response,id:rpc.id};
      if (detail?.pairing_state==='awaiting_consent' || (detail?.connection_stage==='waiting_for_poll' && detail.not_started===true)) {
        // Keep a normal probe passive. Only a user's explicit request authorizes a new page.
        const command=pairCommand+' --reopen';
        const message=detail.error+' 原页无法恢复且用户要求重开时，在本机执行 '+command+'。';
        return {...response,id:rpc.id,result:{...response.result,content:[{type:'text',text:message}],
          structuredContent:{...detail,error:message,reopen_command:command,reopen_requires_user_request:true}}};
      }
      return {...response,id:rpc.id};
    },
    close() { closed=true;subscribed();current?.socket.destroy(); },
  };
}
