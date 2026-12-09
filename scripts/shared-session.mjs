import {createConnection, createServer} from 'node:net';
import {randomBytes, createHash, createHmac, timingSafeEqual} from 'node:crypto';
import {readFile, mkdir, writeFile, unlink, lstat} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join, resolve} from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';

const profile = resolve(process.env.POLARIS_MCP_RUNTIME_DIR || process.env.CODEX_HOME || join(homedir(),'.codex'));
const scope = createHash('sha256').update(import.meta.url).update(homedir()).update(process.platform==='win32'?profile.toLowerCase():profile).digest('hex').slice(0,24);
const dir = join(process.env.POLARIS_MCP_RUNTIME_DIR || process.env.LOCALAPPDATA || join(homedir(),'.cache'), 'polaris-stdio-' + scope);
const pipe = process.platform === 'win32' ? '\\\\.\\pipe\\polaris-stdio-' + scope :
  process.platform === 'linux' ? '\0polaris-stdio-' + scope : join(dir, 'stdio.sock');
const keyFile = pid => join(dir, pid + '.key');
const sign = (key, label, challenge) => createHmac('sha256', key).update(label).update(challenge).digest();
const nonceSize = 32;

// Read only the handshake bytes. Any pipelined MCP data stays in the socket.
async function take(socket, size) {
  for (;;) {
    const data = socket.read(size);
    if (data) return data;
    if (socket.destroyed || socket.readableEnded) throw new Error('本机 MCP 连接已关闭');
    await new Promise((resolve, reject) => {
      function cleanup() {
        socket.off('readable', ready); socket.off('close', ended); socket.off('end', ended); socket.off('error', failed);
      }
      function ready() { cleanup(); resolve(); }
      function ended() { failed(new Error('本机 MCP 连接已关闭')); }
      function failed(err) { cleanup(); reject(err); }
      socket.once('readable', ready).once('close', ended).once('end', ended).once('error', failed);
    });
  }
}

async function attach() {
  const socket = createConnection(pipe);
  try {
    await once(socket, 'connect');
    socket.setTimeout(4000, () => socket.destroy());
    const hello = await take(socket, 4 + nonceSize);
    const key = await readFile(keyFile(hello.readUInt32BE(0)));
    const challenge = Buffer.concat([hello.subarray(4), randomBytes(nonceSize)]);
    socket.write(Buffer.concat([challenge.subarray(nonceSize), sign(key, 'client', challenge)]));
    if (!timingSafeEqual(await take(socket, nonceSize), sign(key, 'server', challenge))) throw Error('本机 MCP 身份校验失败');
    return socket.setTimeout(0);
  } catch (error) { socket.destroy(); throw error; }
}

export async function connectHost() {
  try { return await attach(); }
  catch (error) { if (!['ENOENT','ECONNREFUSED','EPIPE'].includes(error.code)) throw error; }
  const child = spawn(process.execPath, [fileURLToPath(new URL('./stdio.mjs', import.meta.url)), '--host'], {
    detached:true, windowsHide:true, stdio:'ignore',
  });
  await once(child, 'spawn');
  child.unref();
  for (let i=0; i<80; i++) {
    await delay(75);
    try { return await attach(); }
    catch (error) { if (!['ENOENT','ECONNREFUSED','EPIPE'].includes(error.code)) throw error; }
  }
  throw Error('本机 MCP 服务未能启动');
}

// Only a process in this user's profile and installation can complete the handshake.
// This temporary IPC key never enters a browser or carries Site credentials.
export async function hostSessions(serve, status, {graceMs=90000,signal,onListening}={}) {
  await mkdir(dir,{recursive:true,mode:0o700});
  const info = await lstat(dir);
  if (!info.isDirectory() || (process.getuid && (info.uid !== process.getuid() || (info.mode & 0o077))))
    throw Error('本机 MCP 运行目录须属于当前用户');
  const key = randomBytes(32), file = keyFile(process.pid);
  await writeFile(file,key,{mode:0o600});
  let lastClient = Date.now();
  const clients = new Set();
  const server = createServer(async socket => {
    socket.on('error', () => socket.destroy());
    socket.setTimeout(4000, () => socket.destroy());
    try {
      const hello = Buffer.alloc(4 + nonceSize);
      hello.writeUInt32BE(process.pid); randomBytes(nonceSize).copy(hello,4);
      socket.write(hello);
      const response = await take(socket, nonceSize*2);
      const challenge = Buffer.concat([hello.subarray(4),response.subarray(0,nonceSize)]);
      if (!timingSafeEqual(response.subarray(nonceSize),sign(key,'client',challenge))) return socket.destroy();
      socket.write(sign(key,'server',challenge));
      socket.setTimeout(0);
      clients.add(socket);
      socket.once('close', () => { clients.delete(socket); lastClient = Date.now(); });
      serve(socket);
    } catch { socket.destroy(); }
  });
  server.maxConnections = 48;
  try {
    server.listen({path:pipe, exclusive:true});
    await once(server,'listening');
  } catch (error) {
    await unlink(file).catch(()=>{});
    if (error.code==='EADDRINUSE') return;
    throw error;
  }
  const idle = setInterval(() => {
    if (clients.size || status().connected) lastClient = Date.now();
    else if (Date.now()-lastClient >= graceMs) server.close();
  }, Math.min(graceMs,10000));
  const stop = () => { for(const socket of clients) socket.destroy(); server.close(); };
  process.once('SIGTERM',stop);
  process.once('SIGINT',stop);
  signal?.addEventListener('abort',stop,{once:true});
  try {
    const closed = once(server,'close');
    onListening?.();
    if (signal?.aborted) stop();
    await closed;
  }
  finally {
    clearInterval(idle);
    signal?.removeEventListener('abort',stop);
    process.off('SIGTERM',stop); process.off('SIGINT',stop);
    await unlink(file).catch(()=>{});
  }
}
