import assert from 'node:assert/strict';
import {execFileSync, spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {EventEmitter, once} from 'node:events';
import net from 'node:net';
import {syncBuiltinESMExports} from 'node:module';
import {readFileSync, existsSync, mkdtempSync, copyFileSync, rmSync, mkdirSync} from 'node:fs';
import {join, dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {CLIENT_VERSION} from './session-relay.mjs';

const entry = fileURLToPath(new URL('../polaris.mjs', import.meta.url));
const run = (...args) => execFileSync(process.execPath, [entry, ...args], {encoding:'utf8'}).trim();
const portal = 'https://polaris-ontology.guoyifan2014.chatgpt.site/workspace#/agents';
assert.equal(run('install','--print'), portal);
for (const name of ['chatgpt','codex','claude','workbuddy']) assert.equal(run('install', name, '--print'), portal + '?client=' + name);
assert.throws(() => run('install','unknown','--print'));
const {mcpServers} = JSON.parse(run('config'));
assert.deepEqual(Object.keys(mcpServers), ['polaris-ontology']);
const configuration = mcpServers['polaris-ontology'];
assert.deepEqual(configuration, {command:process.execPath, args:[entry, 'serve']});
const marketplace = JSON.parse(readFileSync(new URL('../.agents/plugins/marketplace.json', import.meta.url)));
const plugin = JSON.parse(readFileSync(new URL('../plugin.json', import.meta.url)));
const pluginMcp = JSON.parse(readFileSync(new URL('../mcp.json', import.meta.url)));
assert.equal(marketplace.name, 'polaris-ontology-mcp');
assert.deepEqual(marketplace.plugins.map(item => [item.name, item.source.path]), [['polaris-ontology-mcp','./']]);
assert.equal(plugin.name, marketplace.name);
assert.equal(plugin.version, CLIENT_VERSION);
const metadata = plugin.extensions['com.openai'];
assert.equal(metadata.interface.displayName, 'polaris ontology MCP');
assert.ok(existsSync(join(dirname(entry), metadata.onboardingSkill)));
assert.deepEqual(Object.keys(pluginMcp.mcpServers), ['polaris-ontology']);
const launcher = pluginMcp.mcpServers['polaris-ontology'];
assert.equal(launcher.command, 'cmd.exe');
assert.deepEqual(launcher.args, ['/d', '/c', '${PLUGIN_ROOT}/scripts/start.cmd']);
assert.ok(existsSync(join(dirname(entry), 'scripts', 'start.cmd')));

const dir = mkdtempSync(join(tmpdir(), 'polaris-entry-'));
try {
  mkdirSync(join(dir, 'scripts'));
  copyFileSync(entry, join(dir, 'polaris.mjs'));
  for (const file of ['session-relay.mjs','device-proof.mjs','wake-setting.mjs'])
    copyFileSync(join(dirname(entry),'scripts',file),join(dir,'scripts',file));
  const git = (...args) => execFileSync('git',args,{cwd:dir,stdio:'pipe'});
  git('init','-b','main');
  git('remote','add','origin','https://example.test/other.git');
  assert.throws(() => execFileSync(process.execPath,[join(dir,'polaris.mjs'),'update','--print'],{stdio:'pipe'}), /./);
  git('remote','set-url','origin','https://github.com/guoyifan0711/polaris-ontology-mcp.git');
  assert.throws(() => execFileSync(process.execPath,[join(dir,'polaris.mjs'),'update','--print'],{stdio:'pipe'}), error => error.stderr.toString().includes('干净的 main'));
} finally { rmSync(dir, {recursive:true,force:true}); }

const runtime = mkdtempSync(join(tmpdir(),'polaris-entry-ipc-'));
process.env.POLARIS_MCP_RUNTIME_DIR = runtime;
const permissionFlag = process.allowedNodeEnvironmentFlags.has('--permission') ? '--permission' : '--experimental-permission';
assert.throws(() => execFileSync(process.execPath,[entry,'pair'],{
  encoding:'utf8',stdio:'pipe',timeout:12000,
  env:{...process.env,NODE_OPTIONS:[permissionFlag,'--allow-fs-read=*','--allow-child-process'].join(' ')},
}), error => error.status===1 && /无权写入.*Polaris 临时连接目录.*ERR_ACCESS_DENIED/.test(error.stderr));
const originalConnect=net.createConnection;
try {
  net.createConnection=()=>{
    const socket=new EventEmitter();
    socket.destroy=()=>{};
    queueMicrotask(()=>socket.emit('error',Object.assign(new Error('connect EPERM'),{code:'EPERM'})));
    return socket;
  };
  syncBuiltinESMExports();
  const {connectHost}=await import('./shared-session.mjs');
  await assert.rejects(connectHost(),error=>error.polarisResource==='pipe' && error.code==='EPERM' && !error.message.includes('临时连接目录'));
} finally {net.createConnection=originalConnect;syncBuiltinESMExports();}
const {startHost} = await import('./stdio.mjs');
const stop = new AbortController();
let listening;
const ready = new Promise(resolve=>{listening=resolve;});
const host = startHost({open:async()=>{throw Error('ping should not open a browser');}},{signal:stop.signal,onListening:listening});
await ready;
const process_ = spawn(configuration.command, configuration.args, {stdio:['pipe','pipe','pipe'],windowsHide:true});
let timeout;
try {
  const lines = createInterface({input:process_.stdout});
  const reply = once(lines, 'line');
  timeout = setTimeout(() => process_.kill(), 8000);
  process_.stdin.write(JSON.stringify({jsonrpc:'2.0',id:1,method:'ping'}) + '\n');
  const [line] = await reply;
  assert.deepEqual(JSON.parse(line).result,{});
  const done = once(process_, 'exit');
  process_.stdin.end();
  assert.equal((await done)[0], 0);
} finally {
  clearTimeout(timeout);if(process_.exitCode === null)process_.kill();
  stop.abort();await host;rmSync(runtime,{recursive:true,force:true});
}
console.log('Unified entry, four clients, update guards, single registration and stdio ping passed.');
