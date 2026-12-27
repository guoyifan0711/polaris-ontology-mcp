import {createServer} from 'node:http';
import {randomBytes, randomUUID, timingSafeEqual} from 'node:crypto';
import {spawn} from 'node:child_process';
import {verifiedProof, windowsDeviceProof} from './device-proof.mjs';
import {wakeBinding,wakeSetting} from './wake-setting.mjs';

export const SITE_ORIGIN = 'https://polaris-ontology.guoyifan2014.chatgpt.site';
export const CLIENT_VERSION = '0.7.3';
export const MAX_RPC_BYTES = 450000 * 3; // Covers the Site's 450,000 UTF-16 code units, including CJK Briefs.
const MAX_INPUT = 65536;
export const MAX_CATALOG_BYTES = 1024 * 1024;
const MAX_RESULT = 8 * 1024 * 1024;
const CONNECTION_TTL = 45000;
const PAGE_RETENTION = 24 * 60 * 60 * 1000;
const MAX_PENDING = 4;
const QUEUE_MS = 30000;
const STAGES = ['claimed', 'processing', 'serializing', 'returning'];
const resultBudget = name => typeof name === 'string' && name.startsWith('polaris_paid_creator_') ? 130000 : 55000;
// Allow both phases, including receipt archiving, to finish on the relay first.
export const pipeCallTimeout = name => QUEUE_MS + resultBudget(name) + 5000;
const elapsed = (start, end) => Math.max(0, Math.round(end - start));
function transportTiming(entry, end, receipt) {
  const timing = {
    relay_ms:elapsed(entry.enqueued, end),
    local_queue_ms:elapsed(entry.enqueued, entry.sent ?? end),
  };
  if (entry.sent !== undefined) timing.browser_ms=elapsed(entry.sent, end);
  if (entry.job.progress && entry.claimed !== undefined) timing.claim_ms=elapsed(entry.sent, entry.claimed);
  if (entry.stage) timing.last_stage=entry.stage;
  if (!receipt) return timing;
  timing.result_receive_ms=elapsed(receipt.start, end);
  const measured = receipt.body.timing;
  for (const key of ['browser_queue_ms','remote_ms','serialize_ms','server_ms','admission_ms','release_ms']) {
    const ms = key === 'server_ms' ?
      receipt.body.body.result?._meta?.['polaris/performance']?.server_ms ?? measured?.[key] : measured?.[key];
    if (Number.isFinite(ms) && ms >= 0 && ms <= 180000) timing[key]=Math.round(ms);
  }
  return timing;
}
const fail = (message, code = -32001) => Object.assign(new Error(message), {code});
const busy = () => Object.assign(fail('当前调用较多，本次请求尚未执行。请等待已有调用完成。', -32003), {connectionStage:'waiting_for_capacity'});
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

export async function createSessionRelay({tools, origin = SITE_ORIGIN, timeoutMs, queueMs = timeoutMs ?? QUEUE_MS,
  idlePollMs = Math.min(6000,queueMs), pollMs = 20000, open = openBrowser, onToolsChanged = () => {},
  now = () => performance.now(), deviceProof = windowsDeviceProof, wakeStore=wakeSetting,
  wakeWaitMs=20000, resumeWaitMs=Math.min(14000,queueMs)} = {}) {
  const secret = randomBytes(32).toString('hex');
  const pending = new Map();
  let concurrent = false;
  let proving = false;
  let deviceKey, waking, preparing, lastLaunch;
  let lastCall = now();
  const wakeSupported = origin===SITE_ORIGIN && process.platform==='win32';
  const binding = () => wakeBinding(origin,identity,deviceKey);
  const wakeEnabled = () => Boolean(wakeSupported && binding() && wakeStore.get()===binding());
  const forgetWake = () => { if (wakeSupported && binding()) wakeStore.take(binding()); };
  const cancelWake = () => waking?.finish(false);
  let idleTimer;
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
  const legacyDelivery = entry => entry.claimed !== undefined && !entry.job.progress;
  const hasDispatched = () => [...pending.values()].some(entry => entry.sent !== undefined);
  // A legacy page cannot poll while forwarding a call. A queue behind work is
  // capacity pressure, not evidence of a lost page. Never discard its grant.
  const watchForPoll = () => {
    if (!pending.size || hasDispatched()) {
      clearTimeout(idleTimer);
      idleTimer = undefined;
    } else if (!idleTimer) {
      idleTimer = setTimeout(() => {
        idleTimer = undefined;
        if (hasDispatched()) return;
        missedPoll = true;
        for (const entry of pending.values()) entry.reject(incompleteCall(true));
      }, pairingId&&!connected() ? Math.max(idlePollMs,resumeWaitMs) : idlePollMs);
    }
  };
  // Keep admission in insertion order, with exactly one dispatch point for
  // queued calls and calls arriving during a long poll. No requeue on loss.
  const takeJobs = () => {
    const jobs = [];
    for (const entry of pending.values()) {
      if (entry.sent !== undefined) continue;
      if (now() >= entry.deadline) { entry.expire(); continue; }
      if (!catalogNames.has(entry.job.rpc.params.name)) {
        entry.reject(fail('请求已不在当前账号的工具目录中', -32602));
        continue;
      }
      entry.sent = now();
      if (concurrent) {
        // A capable page must await the claimed acknowledgement before execution.
        // Time waiting for its scheduler remains inside the original queue cap.
        entry.job.progress = true;
        entry.job.execution_timeout_ms = entry.budget;
      } else entry.start();
      jobs.push(entry.job);
      if (!concurrent) break;
    }
    watchForPoll();
    return jobs;
  };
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
  const disconnect = (message, {retainLegacyResults=false}={}) => {
    cancelWake();
    deviceKey = null;
    identity = null;
    pairingId = null;
    pageOpened = false;
    lastReopen = null;
    lastSeen = 0;
    missedPoll = false;
    clearTimeout(expiry);
    replaceCatalog(tools);
    concurrent = false;
    for (const waiter of discovery) waiter.reject(fail(message));
    if (waiter) { waiter.finish([]); waiter = null; }
    for (const entry of pending.values()) {
      // A serial page cannot heartbeat while awaiting its response. Expiring a
      // non-resumable grant still removes the account and authorized catalog.
      if (retainLegacyResults && legacyDelivery(entry) && now() < entry.deadline) {
        entry.returnOnly = true;
        continue;
      }
      entry.reject(incompleteCall(entry.sent === undefined, message));
    }
  };
  const heartbeat = () => {
    lastSeen = now();
    missedPoll = false;
    clearTimeout(expiry);
    if (!pairingId) expiry = setTimeout(() => disconnect('Site 会话连接已超时，请重新连接',
      {retainLegacyResults:true}), CONNECTION_TTL).unref();
  };
  // A source check is the only wake trigger. Hold it outside the business
  // queue until a live page is available. Never reclaim anything sent.
  async function prepareSource(){
    if(pending.size||closing||!wakeSupported)return;
    const grant=pairingId;
    if(identity){
      if(!grant||!wakeEnabled())return;
      if(connected()&&!missedPoll&&now()-lastCall<CONNECTION_TTL)return;
      // A sleeping tab can still own a long poll. Ask for a fresh poll
      // without sending it an RPC or relying on its old lease.
      if(waiter)waiter.finish([]);
      const started=performance.now();
      while(!waiter && !pending.size && !closing && pairingId===grant && performance.now()-started<idlePollMs)
        await new Promise(resolve=>setTimeout(resolve,Math.min(80,idlePollMs)));
      if(pairingId!==grant)throw incompleteCall(true,'等待期间原配对已改变');
      if(waiter||pending.size||closing||!wakeEnabled())return;
    }else if(pageOpened)return;
    const expected=wakeStore.get();
    if(!expected || (grant && expected!==binding()) ||
       (lastLaunch!==undefined && now()-lastLaunch<30000) || !wakeStore.take(expected))return;
    if(grant)disconnect('正在重新核验原账号和设备');
    lastLaunch=openedAt=now();
    pageOpened=true;
    const id=randomUUID();
    const ok=await new Promise(resolve=>{
      const finish=success=>{
        if(waking?.id!==id)return;
        clearTimeout(timer);
        waking=null;
        if(!success){pageOpened=false;deviceKey=null;}
        resolve(success);
      };
      const timer=setTimeout(()=>finish(false),wakeWaitMs);
      waking={id,expected,finish};
      const url=new URL(connectUrl);
      url.searchParams.set('reopen',randomUUID());
      url.hash+='&wake='+id;
      Promise.resolve().then(()=>open(url.href)).catch(()=>finish(false));
    });
    if(!ok||!connected()||binding()!==expected)throw Object.assign(fail('未能自动唤醒。请核对原账号和设备后重新配对。'),
      {pairingState:'wake_unconfirmed',connectionStage:'waiting_for_poll'});
  }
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
    if (!['/ready','/poll','/progress','/result','/disconnect','/status','/device-proof','/wake-setting','/wake-cancel'].includes(path)) return send(404, {error: '路径不存在'});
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
      if (path === '/wake-cancel' && request.method==='POST') {
        const body=await readBody(request,256);
        if(!waking||body?.wake_id!==waking.id)return send(409,{error:'唤醒请求已过期'});
        cancelWake();
        return send(200,{cancelled:true});
      }
      if (path === '/wake-setting' && request.method==='POST') {
        const body=await readBody(request,256);
        if(!wakeSupported||!connected()||!pairingId||request.headers['x-polaris-pairing']!==pairingId||
          typeof body?.enabled!=='boolean'||!binding())return send(409,{error:'请先完成账号和设备验证'});
        if(body.enabled){
          const previous=wakeStore.get();
          if(previous && previous!==binding())wakeStore.take(previous);
          wakeStore.set(binding());
        }
        else forgetWake();
        return send(200,{enabled:wakeEnabled()});
      }
      if (path === '/device-proof') {
        if (request.method !== 'POST') return send(405, {error:'请求方法无效'});
        if (origin !== SITE_ORIGIN) return send(403, {error:'请求来源无效'});
        // An initial pairing has only the fragment bearer. Once connected,
        // only the active, still valid page may request a device signature.
        const grant = pairingId,opening=waking;
        const currentPage = () => !closing && waking===opening && pairingId === grant && (identity ?
          grant && connected() && request.headers['x-polaris-pairing'] === grant :
          request.headers['x-polaris-pairing'] === undefined);
        if (!currentPage()) return send(409, {error:'配对已变更'});
        const body = await readBody(request,256);
        if (typeof body?.challenge !== 'string' || !/^[a-f0-9]{64}$/.test(body.challenge) ||
            typeof body.enroll !== 'boolean' || Object.keys(body).length !== 2)
          return send(400, {error:'设备验证请求无效'});
        if (!currentPage()) return send(409, {error:'配对已变更'});
        const unavailable = {available:false};
        if (proving) return send(200, unavailable);
        proving = true;
        try {
          const message = Buffer.from(JSON.stringify(['polaris-device-v1',origin,String(address.port),secret,body.challenge]),'utf8');
          const proof = verifiedProof(message,await deviceProof(message,body.enroll));
          if (!currentPage()) return send(409, {error:'配对已变更'});
          if(proof)deviceKey=proof.public_key;
          return send(200, proof ?? unavailable);
        } catch { return send(200, unavailable); }
        finally { proving = false; }
      }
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
        if(waking || body.wake_id!==undefined){
          if(!waking||waking.id!==body.wake_id||body.idle_recovery!==true||
              waking.expected!==wakeBinding(origin,body,deviceKey))return send(409,{error:'自动唤醒未通过原账号与设备核验'});
        }
        for (const entry of pending.values()) {
          if (entry.returnOnly) entry.reject(incompleteCall(false,'原连接已被替换'));
        }
        if (body.idle_recovery === true && !identity) {
          // Allow an explicit consent to survive a lost first acknowledgement.
          pairingId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(body.consent_id || '') ? body.consent_id : randomUUID();
        }
        if (!connected() && waiter) waiter.finish([]);
        identity = {email, subject};
        concurrent = body.concurrent === true;
        heartbeat();
        if(waking){
          wakeStore.set(waking.expected);
          waking.finish(true);
        }
        replaceCatalog(next);
        for (const waiter of discovery) waiter.resolve(next);
        return send(200, {connected:true, client_version:CLIENT_VERSION, progress:true, max_pending:MAX_PENDING,
          ...(pairingId ? {resume_id:pairingId} : {}),
          ...(wakeSupported && pairingId ? {wake_supported:true,wake_enabled:wakeEnabled()} : {})});
      }
      if (path === '/status' && request.method === 'GET') return send(200, {connected: connected(), identity, pending: pending.size});
      if (path === '/disconnect' && request.method === 'POST') {
        const body = await readBody(request, MAX_INPUT);
        if ((body?.resume_id ?? null) !== pairingId) return send(409, {error:'配对已变更'});
        if(body?.forget_wake===true)forgetWake();
        disconnect('Site 会话连接已断开');
        return send(200, {connected: false});
      }
      if (pairingId && request.headers['x-polaris-pairing'] !== pairingId) return send(409, {error:'配对已变更'});
      const inactive = () => send(409, pairingId ? {code:'resume_required',error:'请恢复当前关联的 Site 会话'} : {error: '请先完成 Site 会话连接'});
      const returning = path === '/result' && request.method === 'POST';
      if (!connected() && !(returning && [...pending.values()].some(legacyDelivery))) return inactive();
      if (path === '/poll' && request.method === 'GET') {
        heartbeat();
        if (waiter) waiter.finish([]);
        const jobs = takeJobs();
        if (jobs.length) return send(200, {jobs});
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
      if ((path === '/progress' || path === '/result') && request.method === 'POST') {
        const start = now();
        const grant = pairingId;
        const body = await readBody(request, path === '/progress' ? 1024 : MAX_RESULT);
        if (grant !== pairingId) return send(409, {error:'配对已变更'});
        const entry = pending.get(body?.id);
        const stale = () => send(400, {code:'stale_job',error:'调用已结束'});
        if (!entry || entry.sent === undefined) return stale();
        if (!connected() && !(returning && legacyDelivery(entry))) return inactive();
        if (now() >= entry.deadline) { entry.expire(); return stale(); }
        if (path === '/progress') {
          const rank = STAGES.indexOf(body.stage);
          if (!entry.job.progress || rank < 0 || (rank > 0 && entry.claimed === undefined)) return send(400, {error:'调用阶段无效'});
          if (rank === 0) {
            if (entry.claimed !== undefined) return stale();
            if (!catalogNames.has(entry.job.rpc.params.name)) {
              entry.reject(fail('请求已不在当前账号的工具目录中', -32602));
              return stale();
            }
            entry.start();
          }
          if (rank > STAGES.indexOf(entry.stage)) entry.stage = body.stage;
          heartbeat();
          return send(200, {received:true});
        }
        if (entry.claimed === undefined || !Number.isInteger(body.status) || !body.body ||
            body.body.jsonrpc !== '2.0' || body.body.id !== entry.job.rpc.id) return send(400, {error: '返回内容不对应当前请求'});
        entry.receipt = {start,body};
        // A late result consumes only its original job. It cannot revive a
        // lease or authorize the next poll, progress update, or tool call.
        if (connected()) heartbeat();
        if ([401,403].includes(body.status)) {
          const denied = 'Site 已拒绝访问，请用获授权的账号重新登录连接';
          forgetWake();
          entry.reject(fail(denied));
          disconnect(denied);
        } else if (body.status >= 500 || body.status === 408) entry.reject(incompleteCall(false,'云端调用失败（HTTP ' + body.status + '）'));
        else if (body.status !== 200) entry.reject(fail('云端调用失败（HTTP ' + body.status + '）', -32002));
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
    async call(rpc, signal, onTiming) {
      if (closing) throw fail('连接已结束');
      signal?.throwIfAborted();
      if (rpc?.method !== 'tools/call' || typeof rpc.params?.name !== 'string') throw fail('工具调用无效', -32602);
      if (Buffer.byteLength(JSON.stringify(rpc)) > MAX_RPC_BYTES) throw fail('调用参数过大', -32602);
      if(rpc.params.name==='polaris_source_status' && wakeSupported && !pending.size &&
         (preparing || (identity ? (missedPoll||!connected()||now()-lastCall>=CONNECTION_TTL)&&wakeEnabled() : !pageOpened&&wakeStore.get()))){
        preparing??=prepareSource().finally(()=>{preparing=null;});
        await preparing;
        signal?.throwIfAborted();
        if(closing)throw fail('连接已结束');
      }
      lastCall=now();
      if (missedPoll && pairingId && !connected() && !hasDispatched()) throw incompleteCall(true);
      if (!connected() && !pairingId) {
        const message = pageOpened ? '已有 Polaris 连接页。请保留原页，若页面提示，再点击“连接本机 Agent”。' :
          '请在当前用户的本机终端运行插件的 pair 命令。若页面提示，再点击“连接本机 Agent”。';
        throw Object.assign(fail(message),{pairingState:pageOpened ? 'awaiting_consent' : 'unpaired'});
      }
      if (!catalogNames.has(rpc.params.name)) throw fail('当前账号的工具目录中没有该工具', -32602);
      if (pending.size >= MAX_PENDING) throw busy();
      const id = randomUUID();
      return new Promise((resolve, reject) => {
        const entry = {job:{id,rpc}, enqueued:now(), budget:timeoutMs ?? resultBudget(rpc.params.name)};
        let timer;
        const finish = fn => value => {
          clearTimeout(timer);
          signal?.removeEventListener('abort',abort);
          pending.delete(id);
          watchForPoll();
          onTiming?.(transportTiming(entry, now(), entry.receipt));
          fn(value);
        };
        const abort = () => pending.get(id)?.reject(fail('发起调用的客户端已结束'));
        entry.resolve = finish(resolve);
        entry.reject = finish(reject);
        entry.expire = () => {
          if (entry.claimed !== undefined) return entry.reject(incompleteCall(false));
          if (hasDispatched()) return entry.reject(busy());
          missedPoll = true;
          entry.reject(incompleteCall(true));
        };
        entry.start = () => {
          clearTimeout(timer);
          entry.claimed = now();
          entry.deadline = entry.claimed + entry.budget;
          timer = setTimeout(entry.expire, entry.budget);
        };
        entry.deadline = entry.enqueued + queueMs;
        timer = setTimeout(entry.expire, queueMs);
        pending.set(id, entry);
        signal?.addEventListener('abort',abort,{once:true});
        if (waiter && connected()) waiter.finish(takeJobs());
        else watchForPoll();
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
