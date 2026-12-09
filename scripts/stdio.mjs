import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import {createInterface} from 'node:readline';
import {createSessionRelay, MAX_RPC_BYTES, CLIENT_VERSION} from './session-relay.mjs';
import {connectHost, hostSessions} from './shared-session.mjs';

const versions = ['2026-07-28','2025-11-25','2025-06-18','2024-11-05'];
const errorReply = (id, code, message) => ({jsonrpc:'2.0',id,error:{code,message}});

function serveClient(socket, relay, listeners) {
  const lifetime = new AbortController();
  const send = value => { if (!socket.destroyed) socket.write(JSON.stringify(value) + '\n'); };
  const changed = () => send({jsonrpc:'2.0',method:'notifications/tools/list_changed'});
  socket.once('close', () => { lifetime.abort(); listeners.delete(changed); });
  async function handle(line) {
    let input;
    try { input = JSON.parse(line); }
    catch { send(errorReply(null, -32700, 'JSON 格式无效')); return; }
    if (!input || Array.isArray(input) || input.jsonrpc !== '2.0' || typeof input.method !== 'string' ||
        (input.id !== undefined && !['string','number'].includes(typeof input.id))) {
      send(errorReply(null, -32600, 'JSON-RPC 请求无效')); return;
    }
    if (input.id === undefined) return;
    const result = value => send({jsonrpc:'2.0', id:input.id, result:value});
    if (input.method === 'initialize') {
      listeners.add(changed);
      result({
        protocolVersion:versions.includes(input.params?.protocolVersion) ? input.params.protocolVersion : '2025-11-25',
        capabilities:{tools:{listChanged:true}},
        serverInfo:{name:'polaris ontology',version:CLIENT_VERSION},
        instructions:'首次发现工具时，在浏览器用获授权的 Sites 账号点击“连接本机 Agent”。保留连接页，短暂中断可自动恢复。先调用 polaris_source_status，再读 polaris_catalog(section="guide")。写入前核对当前版本并在写入后回读。申请删除只能提供 confirmation_url，由有权限的人亲自在网页确认删除。',
      });
    } else if (input.method === 'ping') result({});
    else if (input.method === 'tools/list') {
      const repair = input.params?._meta?.polarisPair === true;
      const alreadyConnected = repair && relay.status().connected;
      try {
        const tools = await relay.discover(lifetime.signal,repair);
        result(repair ? {tools,_meta:{polarisPair:alreadyConnected ? 'existing' : 'confirmed'}} : {tools});
      }
      catch (error) { send(errorReply(input.id, error.code || -32001, error.message)); }
    } else if (input.method === 'tools/call') {
      try { send(await relay.call(input,lifetime.signal)); }
      catch (error) {
        const detail = {error:error.message,connection_required:error.code===-32001};
        if (error.connectionStage) {
          detail.code=error.code;
          detail.connection_stage=error.connectionStage;
          if (error.connectionStage==='waiting_for_poll') detail.not_started=true;
          else detail.outcome_unknown=true;
        }
        result({isError:true,content:[{type:'text',text:error.message}],structuredContent:detail});
      }
    } else send(errorReply(input.id, -32601, '方法不存在'));
  }

  let buffer = '', dropping = false;
  socket.setEncoding('utf8');
  socket.on('data', chunk => {
    for (const part of chunk.split(/(?<=\n)/)) {
      if (!dropping) buffer += part;
      if (Buffer.byteLength(buffer) > MAX_RPC_BYTES) { dropping = true; buffer = ''; }
      if (part.endsWith('\n')) {
        if (dropping) { dropping = false; send(errorReply(null, -32600, '请求过大')); }
        else if (buffer.trim()) void handle(buffer.trim()).catch(() => send(errorReply(null,-32603,'本机查询暂不可用')));
        buffer = '';
      }
    }
  });
}

export async function startHost(options={}, lifecycle) {
  const {tools} = JSON.parse(await readFile(new URL('../tool-catalog.json',import.meta.url),'utf8'));
  const listeners = new Set();
  const relay = await createSessionRelay({tools,...options,onToolsChanged:() => { for (const notify of listeners) notify(); }});
  try { await hostSessions(socket => serveClient(socket,relay,listeners),relay.status,lifecycle); }
  finally { await relay.close(); }
}

export async function serveStdio() {
  const socket = await connectHost();
  socket.on('error', error => { console.error(error.message); process.exitCode=1; });
  socket.once('close', () => { process.stdin.unpipe(socket); process.stdin.pause(); });
  process.stdin.pipe(socket).pipe(process.stdout);
}

export async function pair() {
  const socket = await connectHost();
  const lines = createInterface({input:socket});
  try {
    console.error('请在 Polaris 浏览器连接页确认当前账号，然后保留该页。');
    socket.write(JSON.stringify({jsonrpc:'2.0',id:'pair',method:'tools/list',params:{_meta:{polarisPair:true}}})+'\n');
    for await (const line of lines) {
      const reply = JSON.parse(line);
      if (reply.id !== 'pair') continue;
      if (reply.error) throw Error(reply.error.message);
      if (reply.result._meta?.polarisPair === 'existing') console.log('已复用当前活动连接。');
      if (reply.result._meta?.polarisPair === 'confirmed') console.log('本次已收到连接页的配对确认。');
      console.log('已读取当前账号的 '+reply.result.tools.length+' 个工具。');
      return;
    }
    throw Error('本机 MCP 连接已结束');
  } finally { lines.close(); socket.destroy(); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === '--host') {
    try { await startHost(); }
    catch (error) {
      if (process.connected && error.polarisResource) {
        process.send({type:'startup-denied',resource:error.polarisResource,code:error.code}, () => {
          if (process.connected) process.disconnect();
        });
      } else console.error(error.message);
      process.exitCode = 1;
    }
  } else await serveStdio();
}
