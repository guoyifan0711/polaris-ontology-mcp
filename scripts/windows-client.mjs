import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import {connectExistingHost} from './shared-session.mjs';

const psQuote = value => "'" + value.replaceAll("'", "''") + "'";
const pairEntry = fileURLToPath(new URL('../polaris.mjs',import.meta.url));
const pairCommand = '& ' + psQuote(process.execPath) + ' ' + psQuote(pairEntry) + ' pair';

function needsPair() {
  return Object.assign(new Error('请让 Agent 在当前用户的本机终端运行一次 ' + pairCommand +
    '。在 Polaris 连接页点击“连接本机 Agent”并保留该页，完成后在原聊天重试。'), {code:-32001,pairCommand,pairingState:'unpaired'});
}

function interrupted(method) {
  return method==='tools/call' ? Object.assign(new Error('本机连接在工具调用期间中断或超时。请先回读原记录，确认执行结果。'),
    {code:-32004,connectionStage:'waiting_for_result'}) : needsPair();
}

// Windows Codex can terminate a stdio client's process tree on refresh. Only the
// explicit pair command owns the relay; an inventory probe never starts one.
export function windowsClient(bootstrap, changed) {
  let current, opening, closed=false;
  async function attach() {
    const socket=await connectExistingHost();
    if (!socket || closed) { socket?.destroy(); return null; }
    const lines=createInterface({input:socket});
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
        },method==='tools/call' ? 35000 : 2000);
        replies.set(id,{resolve,reject,method,timer});
        socket.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n',error=>{ if (error) socket.destroy(); });
      });
    }
    const peer={socket,request};
    socket.on('error',()=>socket.destroy());
    socket.once('close',()=>{
      if (current===peer) current=null;
      for (const {method,reject,timer} of replies.values()) {
        clearTimeout(timer);
        reject(interrupted(method));
      }
      replies.clear();
      lines.close();
      if (!closed) changed();
    });
    lines.on('line',line=>{
      let msg;
      try { msg=JSON.parse(line); } catch { socket.destroy();return; }
      if (msg.method==='notifications/tools/list_changed') { changed();return; }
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
    async list() {
      try {
        const peer=await host();
        if (!peer) throw needsPair();
        const response=await peer.request('tools/list',{});
        if (response.error) throw Object.assign(new Error(response.error.message),{code:response.error.code});
        return response.result;
      } catch {
        // A disappearing or inaccessible relay cannot prevent public tool discovery.
        // A real call still reports the specific connection or permission error.
        return {tools:bootstrap};
      }
    },
    async call(rpc,signal) {
      signal.throwIfAborted();
      const peer=await host();
      signal.throwIfAborted();
      if (!peer) throw needsPair();
      const response=await peer.request('tools/call',rpc.params);
      if (response.result?.isError && response.result.structuredContent?.pairing_state==='unpaired') throw needsPair();
      return {...response,id:rpc.id};
    },
    close() { closed=true;current?.socket.destroy(); },
  };
}
