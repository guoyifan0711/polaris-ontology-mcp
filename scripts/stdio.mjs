import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import {createInterface} from 'node:readline';
import {createSessionRelay, MAX_RPC_BYTES, CLIENT_VERSION} from './session-relay.mjs';
import {connectHost, hostSessions} from './shared-session.mjs';
import {windowsClient} from './windows-client.mjs';
import {forCodex} from './catalog.mjs';

const versions = ['2026-07-28','2025-11-25','2025-06-18','2024-11-05'];
const errorReply = (id, code, message) => ({jsonrpc:'2.0',id,error:{code,message}});

function serveClient(inputStream, output, session, listeners) {
  let codex=false;
  const lifetime = new AbortController();
  // Some stdio clients (including Windows 0.7.1) split on Unicode lines.
  // Escape only wire text. Both MCP representations decode to the original.
  const send = value => {
    if (output.destroyed || lifetime.signal.aborted) return;
    const line=JSON.stringify(value).replace(/[\u0085\u2028\u2029]/g,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'));
    output.write(line+'\n');
  };
  const changed = () => send({jsonrpc:'2.0',method:'notifications/tools/list_changed'});
  const end = () => { lifetime.abort(); listeners.delete(changed); };
  inputStream.once('end',end);
  inputStream.once('close',end);
  async function handle(line) {
    let input;
    try { input = JSON.parse(line); }
    catch { send(errorReply(null, -32700, 'JSON 格式无效')); return; }
    if (!input || Array.isArray(input) || input.jsonrpc !== '2.0' || typeof input.method !== 'string' ||
        (input.id !== undefined && !['string','number'].includes(typeof input.id))) {
      send(errorReply(null, -32600, 'JSON-RPC 请求无效')); return;
    }
    if (input.id === undefined) {
      if (input.method==='notifications/initialized' && listeners.has(changed)) session.initialized?.();
      return;
    }
    const result = value => send({jsonrpc:'2.0', id:input.id, result:value});
    if (input.method === 'initialize') {
      codex=/^codex(?:[-_]|$)/i.test(input.params?.clientInfo?.name??'');
      listeners.add(changed);
      result({
        protocolVersion:versions.includes(input.params?.protocolVersion) ? input.params.protocolVersion : '2025-11-25',
        // The same installation can expose a public, authorized or revoked
        // inventory. It is unsafe to reuse a startup snapshot across sessions.
        capabilities:{tools:{listChanged:true},experimental:{'codex/tool-catalog-cache':{cacheable:false}}},
        serverInfo:{name:'polaris ontology',version:CLIENT_VERSION},
        // The Codex plugin budget counts this namespace text once per tool.
        instructions:codex ? '先查 polaris_source_status。confirmation_url 须本人亲自在网页确认。' :
          '先调用 polaris_source_status。若返回 pair_command，请 Agent 在当前用户的本机终端执行一次，保留连接页，仅在页面提示时请用户确认。是否记住设备由用户本人选择。若收到 reopen_command，请在用户明确要求重新打开配对页后执行一次。已送达但结果未知的写入先读回原记录。配对后请响应 tools/list_changed 重新读取 tools/list，按账号权限发现工具。在原聊天读取来源状态、polaris_catalog(section="guide") 和一条可见记录。写入前核对版本并在写入后回读。申请删除只能提供 confirmation_url，由有权限的人亲自在网页确认删除。',
      });
    } else if (input.method === 'ping') result({});
    else if (input.method === 'tools/list') {
      const repair = input.params?._meta?.polarisPair === true;
      try {
        const page=await session.list(lifetime.signal,repair,input.params?._meta?.polarisReopen === true);
        result(codex ? {...page,tools:forCodex(page.tools)} : page);
      }
      catch (error) { send(errorReply(input.id, error.code || -32001, error.message)); }
    } else if (input.method === 'tools/call') {
      const started = performance.now();
      let measured;
      // The relay records individual phases. The Windows stdio front end also
      // sees the named-pipe round trip. Neither layer modifies business data.
      const timed = value => {
        const timing = measured ?? value._meta?.polaris_timing;
        const total_ms = Math.round(performance.now() - started);
        return {...value,_meta:{...value._meta,polaris_timing:{...timing,total_ms}}};
      };
      try {
        const reply = await session.call(input,lifetime.signal, timing => { measured = timing; });
        send(reply.result ? {...reply,result:timed(reply.result)} : reply);
      }
      catch (error) {
        const detail = {error:error.message,connection_required:error.code===-32001};
        if (error.pairCommand) detail.pair_command=error.pairCommand;
        if (error.pairingState) detail.pairing_state=error.pairingState;
        if (error.connectionStage) {
          detail.code=error.code;
          detail.connection_stage=error.connectionStage;
          if (error.connectionStage==='waiting_for_result') detail.outcome_unknown=true;
          else detail.not_started=true;
        }
        result(timed({isError:true,content:[{type:'text',text:error.message}],structuredContent:detail}));
      }
    } else send(errorReply(input.id, -32601, '方法不存在'));
  }

  let buffer = '', dropping = false;
  inputStream.setEncoding('utf8');
  inputStream.on('data', chunk => {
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
  return lifetime.signal;
}

export async function startHost(options={}, lifecycle) {
  const {tools} = JSON.parse(await readFile(new URL('../tool-catalog.json',import.meta.url),'utf8'));
  const listeners = new Set();
  const relay = await createSessionRelay({tools,...options,onToolsChanged:() => { for (const notify of listeners) notify(); }});
  const session = {
    async list(signal,repair,reopen) {
      if (!repair) return {tools:relay.tools};
      const state=relay.status();
      const existing=state.connected && !(reopen && state.missedPoll);
      const tools=await relay.discover(signal,reopen);
      return {tools,_meta:{polarisPair:existing ? 'existing' : 'confirmed'}};
    },
    call:relay.call,
  };
  try { await hostSessions(socket => serveClient(socket,socket,session,listeners),relay.holdsPage,lifecycle); }
  finally { await relay.close(); }
}

// Read the inventory through the existing local relay, without opening a
// browser or forwarding a business call. Full fields require a specific
// tool from this inventory. Do not disclose identity or connection data.
export async function catalogSummary(requested) {
  if (requested!==undefined && !/^[A-Za-z0-9_.-]{1,128}$/.test(requested)) throw Error('工具名无效');
  const {tools}=JSON.parse(await readFile(new URL('../tool-catalog.json',import.meta.url),'utf8'));
  const client=windowsClient(tools,()=>{});
  try {
    const page=await client.list();
    const names=page.tools.map(tool=>tool.name).sort();
    const source=page.tools===tools ? 'bootstrap_fallback' :
      JSON.stringify(page.tools)===JSON.stringify(tools) ? 'bootstrap_relay' : 'relay';
    const header={client_version:CLIENT_VERSION,source,tool_count:names.length};
    if (requested===undefined) return {...header,names};
    const tool=page.tools.find(t=>t.name===requested);
    if (!tool) throw Error('当前目录没有此工具。请核对配对页和账号权限。');
    return {...header,name:tool.name,description:tool.description,inputSchema:tool.inputSchema};
  } finally { client.close(); }
}

export async function serveStdio() {
  if (process.platform === 'win32') {
    const {tools} = JSON.parse(await readFile(new URL('../tool-catalog.json',import.meta.url),'utf8'));
    const listeners = new Set();
    const client = windowsClient(tools,() => { for (const notify of listeners) notify(); });
    const signal = serveClient(process.stdin,process.stdout,client,listeners);
    signal.addEventListener('abort',client.close,{once:true});
    return;
  }
  const socket = await connectHost();
  socket.on('error', error => { console.error(error.message); process.exitCode=1; });
  socket.once('close', () => { process.stdin.unpipe(socket); process.stdin.pause(); });
  process.stdin.pipe(socket).pipe(process.stdout);
}

export async function pair(reopen=false) {
  const socket = await connectHost();
  const lines = createInterface({input:socket});
  let discovered;
  let retriedAfterMissedPoll=false;
  const requestPair=()=>socket.write(JSON.stringify({jsonrpc:'2.0',id:'pair',method:'tools/list',params:{_meta:{polarisPair:true,polarisReopen:reopen}}})+'\n');
  try {
    console.error('正在等待 Polaris 连接页验证。请保留该页，仅在页面提示时确认账号并连接。');
    requestPair();
    for await (const line of lines) {
      const reply = JSON.parse(line);
      if (reply.id === 'pair') {
        if (reply.error) throw Error(reply.error.message);
        discovered=reply.result;
        socket.write(JSON.stringify({jsonrpc:'2.0',id:'proof',method:'tools/call',params:{name:'polaris_source_status',arguments:{}}})+'\n');
      } else if (reply.id === 'proof') {
        if (reopen && !retriedAfterMissedPoll && discovered?._meta?.polarisPair==='existing' &&
            reply.result?.structuredContent?.connection_stage==='waiting_for_poll') {
          // A recently closed tab can still have a fresh heartbeat. Only an
          // explicit reopen may replace it after a source read went unclaimed.
          retriedAfterMissedPoll=true;
          requestPair();
          continue;
        }
        if (reply.error || reply.result?.isError || !reply.result?.structuredContent?.source_snapshot)
          throw Error(reply.error?.message || reply.result?.structuredContent?.error || '配对页尚未成功转发来源查询。');
        console.log(discovered._meta?.polarisPair === 'existing' ? '已复用当前活动连接。' : '本次已收到连接页的配对确认。');
        console.log('已通过配对页读回来源快照，已读取当前账号的 '+discovered.tools.length+' 个工具。');
        return;
      }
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
