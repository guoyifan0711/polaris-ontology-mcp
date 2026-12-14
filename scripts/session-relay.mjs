import {createServer} from 'node:http';
import {randomBytes, randomUUID, timingSafeEqual} from 'node:crypto';
import {spawn} from 'node:child_process';

export const SITE_ORIGIN = 'https://polaris-ontology.guoyifan2014.chatgpt.site';
export const CLIENT_VERSION = '0.6.3';
export const MAX_RPC_BYTES = 450000 * 3; // Covers the Site's 450,000 UTF-16 code units, including CJK Briefs.
const MAX_INPUT = 65536;
export const MAX_CATALOG_BYTES = 1024 * 1024;
const MAX_RESULT = 8 * 1024 * 1024;
const CONNECTION_TTL = 45000;
const PAGE_RETENTION = 24 * 60 * 60 * 1000;
const fail = (message, code = -32001) => Object.assign(new Error(message), {code});
function incompleteCall(queued, reason) {
  const message = queued ? '原连接页未领取请求。请切回原页并重试。原页缺少配对信息或已关闭时，可以要求 Agent 重新打开。' :
    '请求已发给连接页，执行结果待确认。写操作请先回读对应记录。';
  return Object.assign(fail(reason ? reason+'。'+message : message, -32004), {connectionStage:queued ? 'waiting_for_poll' : 'waiting_for_result'});
}

async function readBody(request, limit) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let failed = false;
    const chunks = [];
    request.on('data', chunk => {
      if (failed) return;
      size += chunk.length;
      if (size > limit) { failed = true; reject(fail('请求过大', 413)); return; }
      chunks.push(chunk);
    });
    request.on('end', () => {
      if (failed) return;
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(fail('JSON 格式无效', 400)); }
    });
    request.on('error', reject);
  });
}

export function openBrowser(url) {
  const command = process.platform === 'win32' ? 'rundll32.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open';
  const args = process.platform === 'win32' ? ['url.dll,FileProtocolHandler', url] : [url];
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {stdio: 'ignore', detached: true, windowsHide: true});
    child.once('error', reject);
    child.once('spawn', () => { child.unref(); resolve(); });
  });
}

export async function createSessionRelay({tools, origin = SITE_ORIGIN, timeoutMs = 30000, pollMs = 20000, open = openBrowser, onToolsChanged = () => {}, now = Date.now} = {}) {
  const secret = randomBytes(32).toString('hex');
  const pending = new Map();
  let queue = [];
  let waiter = null;
  let identity = null;
  let pairingId = null;
  const discovery = new Set();
  let lastSeen = 0;
  let missedPoll = false;
  let pageOpened = false;
  let openedAt = 0;
  let lastReopen = null;
  let closing = false;
  let closed;
  let acknowledgeExit;
  let catalog = tools;
  let catalogNames = new Set(tools.map(tool => tool.name));
  let expiry;
  const connected = () => identity !== null && now() - lastSeen < CONNECTION_TTL;
  const prompt = async reopen => {
    if (pageOpened && (!reopen || (lastReopen !== null && now() - lastReopen < 30000))) return;
    if (reopen) lastReopen = now();
    pageOpened = true;
    openedAt = now();
    // A tab running an older page may ignore fragment-only navigation. A fresh public URL
    // loads a document there too. Only the fragment carries the actual pairing parameters.
    const pageUrl = new URL(connectUrl);
    if (reopen) pageUrl.searchParams.set('reopen', randomUUID());
    try { await open(pageUrl.href); }
    catch { pageOpened = false; lastReopen = null; throw fail('无法打开浏览器连接页。请检查本机默认浏览器设置后重试。'); }
  };
  const replaceCatalog = next => {
    if (JSON.stringify(catalog) === JSON.stringify(next)) return;
    catalog = next;
    catalogNames = new Set(next.map(tool => tool.name));
    onToolsChanged();
  };
  const disconnect = message => {
    identity = null;
    pairingId = null;
    pageOpened = false;
    lastReopen = null;
    lastSeen = 0;
    missedPoll = false;
    clearTimeout(expiry);
    replaceCatalog(tools);
    const queued = new Set(queue.map(job => job.id));
    queue = [];
    for (const waiter of discovery) waiter.reject(fail(message));
    if (waiter) { waiter.finish([]); waiter = null; }
    for (const [id, entry] of pending) entry.reject(incompleteCall(queued.has(id), message));
  };
  const heartbeat = () => {
    lastSeen = now();
    missedPoll = false;
    clearTimeout(expiry);
    if (!pairingId) expiry = setTimeout(() => disconnect('Site 会话连接已超时，请重新连接'), CONNECTION_TTL).unref();
  };
  const server = createServer(async (request, response) => {
    const address = server.address();
    const sameHost = request.headers.host === '127.0.0.1:' + address.port;
    const sameOrigin = request.headers.origin === origin;
    const send = (status, value) => {
      if (response.destroyed || response.writableEnded) return;
      response.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        ...(sameOrigin && sameHost ? {'Access-Control-Allow-Origin': origin, Vary: 'Origin'} : {}),
      });
      response.end(value === undefined ? undefined : JSON.stringify(value));
    };
    if (!sameHost || !sameOrigin) return send(403, {error: '请求来源无效'});
    const path = request.url;
    if (!['/ready','/poll','/result','/disconnect','/status'].includes(path)) return send(404, {error: '路径不存在'});
    if (request.method === 'OPTIONS') {
      response.writeHead(204, {
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-Polaris-Pairing',
        'Access-Control-Allow-Private-Network': 'true',
        'Access-Control-Max-Age': '600', Vary: 'Origin', 'Cache-Control': 'no-store',
      });
      return response.end();
    }
    const bearer = request.headers.authorization || '';
    const expected = 'Bearer ' + secret;
    if (Buffer.byteLength(bearer) !== Buffer.byteLength(expected) || !timingSafeEqual(Buffer.from(bearer), Buffer.from(expected))) return send(401, {error: '本次连接信息无效，请回到 Codex 重试'});
    const reportExit = () => {
      acknowledgeExit?.(request.headers['x-polaris-pairing'], response);
      send(410, {code:'relay_closed', error:'本机 Agent 已结束，可以关闭此页。下次使用 Polaris 时，请回到 Codex 发起查询。'});
    };
    if (closing) return reportExit();
    try {
      if (path === '/ready' && request.method === 'POST') {
        const body = await readBody(request, MAX_CATALOG_BYTES);
        if (body?.protocol !== 2) return send(400, {error: '连接页尚未更新，请重新打开 Polaris 连接页'});
        const {email, subject, tools: next} = body;
        if (typeof email !== 'string' || email.length > 254 || !email.includes('@') ||
            (subject !== null && (typeof subject !== 'string' || subject.length > 512))) return send(400, {error: 'Site 账号信息无效'});
        if (!Array.isArray(next) || next.some(t => !t || typeof t.name !== 'string' || !/^[A-Za-z0-9_.-]{1,128}$/.test(t.name) || t.inputSchema?.type !== 'object')) return send(400, {error: '云端工具目录不符'});
        const names = new Set(next.map(t => t.name));
        if (names.size !== next.length || !names.has('polaris_source_status')) return send(400, {error: '云端工具目录不符'});
        if (identity && (identity.email !== email || identity.subject !== subject)) return send(409, {error: '当前连接属于另一个账号，请先断开连接'});
        if (body.resume_id !== undefined && (!pairingId || body.resume_id !== pairingId))
          return send(409, {error: '原配对已结束，请重新连接'});
        if (pairingId && (body.resume_id ?? body.consent_id) !== pairingId) return send(409, {error: '已有连接页正在使用本机 Agent'});
        if (body.idle_recovery === true && !identity) {
          // Allow an explicit consent to survive a lost first acknowledgement.
          pairingId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(body.consent_id || '') ? body.consent_id : randomUUID();
        }
        if (!connected() && waiter) waiter.finish([]);
        identity = {email, subject};
        heartbeat();
        replaceCatalog(next);
        for (const waiter of discovery) waiter.resolve(next);
        return send(200, {connected: true, client_version:CLIENT_VERSION, ...(pairingId ? {resume_id:pairingId} : {})});
      }
      if (path === '/status' && request.method === 'GET') return send(200, {connected: connected(), identity, pending: pending.size});
      if (path === '/disconnect' && request.method === 'POST') {
        const body = await readBody(request, MAX_INPUT);
        if ((body?.resume_id ?? null) !== pairingId) return send(409, {error:'配对已变更'});
        disconnect('Site 会话连接已断开');
        return send(200, {connected: false});
      }
      if (pairingId && request.headers['x-polaris-pairing'] !== pairingId) return send(409, {error:'配对已变更'});
      if (!connected()) return send(409, pairingId ? {code:'resume_required',error:'请恢复当前关联的 Site 会话'} : {error: '请先完成 Site 会话连接'});
      if (path === '/poll' && request.method === 'GET') {
        heartbeat();
        const jobs = queue.filter(job => {
          const entry = pending.get(job.id);
          if (entry && now() < entry.deadline && catalogNames.has(job.rpc.params.name)) return true;
          entry?.reject(now() >= entry.deadline ? incompleteCall(true) : fail('请求已不在当前账号的工具目录中', -32602));
          return false;
        });
        queue = [];
        if (jobs.length) return send(200, {jobs});
        if (waiter) waiter.finish([]);
        const current = {finish: jobs => {
          clearTimeout(timer);
          if (waiter === current) waiter = null;
          if (closing) reportExit();
          else send(200, {jobs});
        }};
        const timer = setTimeout(() => current.finish([]), pollMs);
        waiter = current;
        response.once('close', () => { clearTimeout(timer); if (waiter === current) waiter = null; });
        return;
      }
      if (path === '/result' && request.method === 'POST') {
        const body = await readBody(request, MAX_RESULT);
        const entry = pending.get(body.id);
        if (!entry) return send(400, {code:'stale_job',error:'调用已结束'});
        if (!Number.isInteger(body.status) || !body.body || body.body.jsonrpc !== '2.0' || body.body.id !== entry.rpcId) return send(400, {error: '返回内容不对应当前请求'});
        heartbeat();
        if ([401,403].includes(body.status)) {
          const denied = 'Site 已拒绝访问，请用获授权的账号重新登录连接';
          entry.reject(fail(denied));
          disconnect(denied);
        } else if (body.status !== 200) entry.reject(fail('云端调用失败（HTTP ' + body.status + '）', -32002));
        else entry.resolve(body.body);
        return send(200, {received: true});
      }
      return send(405, {error: '请求方法无效'});
    } catch (error) { return send(error.code === 413 ? 413 : 400, {error: error.code === 413 ? '请求过大' : '请求无效'}); }
  });
  server.requestTimeout = 35000;
  server.headersTimeout = 5000;
  server.maxConnections = 12;
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const port = server.address().port;
  const connectUrl = origin + '/mcp-connect#port=' + port + '&key=' + secret + '&bridge=2';
  return {
    port,
    connectUrl,
    get tools() { return catalog; },
    holdsPage() { return connected() || ((pageOpened || pairingId !== null) && now()-Math.max(lastSeen,openedAt)<PAGE_RETENTION); },
    status() { return {connected: connected(), identity, pending: pending.size, missedPoll}; },
    async discover(signal, reopen = false) {
      signal?.throwIfAborted();
      if (connected() && !(reopen && missedPoll)) return catalog;
      if (reopen && identity) {
        if (pending.size) throw fail('有调用正在等待原连接页。请等调用返回后再重新打开。');
        disconnect('已按要求重新打开连接页');
      }
      // Passive calls never reach here. An ordinary pair keeps waiting for its
      // original page even when the command is retried after its own timeout.
      if (!identity || reopen) await prompt(reopen);
      if (connected()) return catalog;
      signal?.throwIfAborted();
      return new Promise((resolve, reject) => {
        const finish = fn => value => {
          clearTimeout(timer);
          discovery.delete(waiter);
          signal?.removeEventListener('abort', abort);
          fn(value);
        };
        const waiter = {resolve:finish(resolve), reject:finish(reject)};
        const abort = () => waiter.reject(fail('客户端已结束'));
        const timer = setTimeout(() => waiter.reject(fail('等待原连接页超时。请切回该页完成连接。原页已关闭时，可明确要求 Agent 重新打开。')), 120000);
        discovery.add(waiter);
        signal?.addEventListener('abort', abort, {once:true});
      });
    },
    async call(rpc, signal) {
      if (closing) throw fail('连接已结束');
      signal?.throwIfAborted();
      if (rpc?.method !== 'tools/call' || typeof rpc.params?.name !== 'string') throw fail('工具调用无效', -32602);
      if (Buffer.byteLength(JSON.stringify(rpc)) > MAX_RPC_BYTES) throw fail('调用参数过大', -32602);
      if (missedPoll && pairingId && !connected()) throw incompleteCall(true);
      if (!connected() && !pairingId) {
        const message = pageOpened ? '已有 Polaris 连接页。请回到原页，点击“连接本机 Agent”并保留该页。' :
          '请在当前用户的本机终端运行插件的 pair 命令，在 Polaris 页面点击“连接本机 Agent”。';
        throw Object.assign(fail(message),{pairingState:pageOpened ? 'awaiting_consent' : 'unpaired'});
      }
      if (!catalogNames.has(rpc.params.name)) throw fail('当前账号的工具目录中没有该工具', -32602);
      if (pending.size >= 4) throw fail('当前调用较多，请等待已有调用完成后重试', -32003);
      const id = randomUUID();
      return new Promise((resolve, reject) => {
        const finish = fn => value => {
          clearTimeout(timer);
          signal?.removeEventListener('abort',abort);
          pending.delete(id);
          queue = queue.filter(job => job.id !== id);
          fn(value);
        };
        const abort = () => pending.get(id)?.reject(fail('发起调用的客户端已结束'));
        const timer = setTimeout(() => {
          const queued = queue.some(job => job.id === id);
          if (queued) missedPoll = true;
          pending.get(id)?.reject(incompleteCall(queued));
        }, timeoutMs);
        pending.set(id, {rpcId: rpc.id, deadline:now()+timeoutMs, resolve: finish(resolve), reject: finish(reject)});
        signal?.addEventListener('abort',abort,{once:true});
        const job = {id, rpc};
        if (waiter && connected()) waiter.finish([job]);
        else queue.push(job);
      });
    },
    close() {
      if (closing) return closed;
      closing = true;
      closed = (async () => {
        const activePair = pairingId;
        // The browser can be between its result acknowledgement and its next poll.
        const notified = activePair && new Promise(resolve => {
          const deadline = setTimeout(resolve, 1000);
          acknowledgeExit = (pair, response) => {
            if (pair === activePair) response.once('finish', () => { clearTimeout(deadline); resolve(); });
          };
        });
        disconnect('本机 MCP 已结束');
        await notified;
        acknowledgeExit = undefined;
        const stopped = new Promise(resolve => server.close(resolve));
        server.closeAllConnections();
        await stopped;
      })();
      return closed;
    },
  };
}
