import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {generateKeyPairSync, randomBytes, randomUUID, sign, webcrypto} from 'node:crypto';
import {request} from 'node:http';
import {powerShellPath, verifiedProof, windowsDeviceProof} from './device-proof.mjs';
import {createSessionRelay, SITE_ORIGIN} from './session-relay.mjs';

const nonce = () => randomBytes(32).toString('hex');
const wire = (port,secret,challenge) => Buffer.from(JSON.stringify(['polaris-device-v1',SITE_ORIGIN,String(port),secret,challenge]));
async function verifyInBrowser(proof,message) {
  const key = await webcrypto.subtle.importKey('raw',Buffer.from(proof.public_key,'base64'),
    {name:'ECDSA',namedCurve:'P-256'},false,['verify']);
  return webcrypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},key,Buffer.from(proof.signature,'base64'),message);
}

// Use a fresh, independently guarded Test namespace. No production key name
// or actual browser connection is read, provisioned or removed by this test.
if (process.platform === 'win32') {
  const testName = 'Polaris.Ontology.MCP.Device.v1.Test.' + randomBytes(16).toString('hex');
  const checkKey = action => execFileSync(powerShellPath(),['-NoLogo','-NoProfile','-NonInteractive','-Command',String.raw`
    $ErrorActionPreference = 'Stop'
    $name = [Console]::In.ReadLine()
    $action = [Console]::In.ReadLine()
    if ($name -cnotmatch '\APolaris\.Ontology\.MCP\.Device\.v1\.Test\.[0-9a-f]{32}\z') { exit 1 }
    $provider = [System.Security.Cryptography.CngProvider]::MicrosoftSoftwareKeyStorageProvider
    $silent = [System.Security.Cryptography.CngKeyOpenOptions]::Silent
    $exists = [System.Security.Cryptography.CngKey]::Exists($name,$provider,$silent)
    if ($action -ceq 'absent') { if ($exists) { exit 2 }; exit 0 }
    if (!$exists) { if ($action -ceq 'cleanup') { exit 0 }; exit 3 }
    $key = [System.Security.Cryptography.CngKey]::Open($name,$provider,$silent)
    try {
      if ($key.KeyName -cne $name -or $key.IsMachineKey) { exit 4 }
      if ($action -ceq 'cleanup') { $key.Delete(); exit 0 }
      if ($key.ExportPolicy -ne [System.Security.Cryptography.CngExportPolicies]::None -or
          $key.KeyUsage -ne [System.Security.Cryptography.CngKeyUsages]::Signing -or
          $key.Algorithm -ne [System.Security.Cryptography.CngAlgorithm]::ECDsaP256) { exit 5 }
    } finally { $key.Dispose() }
  `],{input:testName+'\n'+action+'\n',windowsHide:true,timeout:7000,stdio:'pipe'});
  checkKey('absent');
  try {
    const first = wire(51111,nonce(),nonce());
    assert.equal(await windowsDeviceProof(first,false,testName),null);
    checkKey('absent');
    const enrolled = verifiedProof(first,await windowsDeviceProof(first,true,testName));
    assert.ok(enrolled,'Windows CNG fixture could not enroll');
    checkKey('policy');
    assert.equal(await verifyInBrowser(enrolled,first),true);
    const next = wire(52222,nonce(),nonce());
    assert.equal(await verifyInBrowser(enrolled,next),false);
    const reused = verifiedProof(next,await windowsDeviceProof(next,false,testName));
    assert.equal(reused?.public_key,enrolled.public_key);
    assert.equal(await verifyInBrowser(reused,next),true);
    assert.equal((await windowsDeviceProof(next,true,testName)).public_key,enrolled.public_key);
  } finally {
    checkKey('cleanup');
    checkKey('absent');
  }
  console.log('PASS scoped user CNG key, probe without creation, no export, enrollment, reuse, WebCrypto verification and cleanup.');
}

let count=0, stored=false, mode='normal', resume, notify;
const {privateKey,publicKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
const {x,y}=publicKey.export({format:'jwk'});
const point=Buffer.concat([Buffer.from([4]),Buffer.from(x,'base64url'),Buffer.from(y,'base64url')]);
const deviceProof=async(message,enroll)=>{
  count++;
  if (mode==='missing') throw Error('provider unavailable');
  if (mode==='wait') await new Promise(resolve=>{resume=resolve;notify();});
  if (enroll) stored=true;
  if (!stored) return null;
  const signed=sign('sha256',mode==='invalid'?Buffer.alloc(1):message,{key:privateKey,dsaEncoding:'ieee-p1363'});
  return {public_key:point.toString('base64'),signature:signed.toString('base64'),extra:'discard'};
};
const tools=[{name:'polaris_source_status',inputSchema:{type:'object'}}];
const relay=await createSessionRelay({tools,deviceProof,open:async()=>assert.fail('proof cannot open a page')});
const secret=new URLSearchParams(new URL(relay.connectUrl).hash.slice(1)).get('key');
const endpoint='http://127.0.0.1:'+relay.port;
const headers={Origin:SITE_ORIGIN,Authorization:'Bearer '+secret,'Content-Type':'application/json'};
const local=(body,overrides={},path='/device-proof')=>fetch(endpoint+path,{method:body?'POST':'GET',headers:{...headers,...overrides},
  body:body&&JSON.stringify(body),signal:AbortSignal.timeout(5000)});
const probe={challenge:nonce(),enroll:false};
const optIn={challenge:nonce(),enroll:true};
try {
  assert.equal((await local()).status,405);
  assert.equal((await local(optIn,{},'/device-proof?extra')).status,404);
  assert.equal((await local(optIn,{Origin:'https://other.example'})).status,403);
  assert.equal((await local(optIn,{Authorization:'Bearer invalid'})).status,401);
  const wrongHost=await new Promise((resolve,reject)=>{
    const call=request(endpoint+'/device-proof',{method:'POST',headers:{...headers,Host:'other.example'}},
      response=>{response.resume();resolve(response.statusCode);});
    call.once('error',reject);
    call.end(JSON.stringify(optIn));
  });
  assert.equal(wrongHost,403);
  assert.equal((await local({...optIn,challenge:'0'.repeat(300)})).status,413);
  for(const bad of [{challenge:nonce()},{...optIn,enroll:'true'},{...optIn,secret:'injected'},{...optIn,challenge:'F'.repeat(64)},
    {...optIn,challenge:'0'.repeat(63)},{...optIn,challenge:['0'.repeat(64)]}])
    assert.equal((await local(bad)).status,400);
  assert.equal(count,0);
  assert.deepEqual(await (await local(probe)).json(),{available:false});
  assert.equal(stored,false);
  const proof=await (await local(optIn)).json();
  assert.deepEqual(Object.keys(proof).sort(),['public_key','signature']);
  assert.equal(await verifyInBrowser(proof,wire(relay.port,secret,optIn.challenge)),true);
  assert.equal(await verifyInBrowser(proof,wire(relay.port,nonce(),optIn.challenge)),false);
  assert.equal(await verifyInBrowser(proof,wire(relay.port,secret,nonce())),false);
  assert.equal(await verifyInBrowser(proof,wire(relay.port+1,secret,optIn.challenge)),false);
  assert.equal(relay.status().identity,null);
  await assert.rejects(relay.call({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:tools[0].name}}),/连接本机 Agent/);
  for(const error of ['missing','invalid']) {
    mode=error;
    assert.deepEqual(await (await local(probe)).json(),{available:false});
  }
  mode='normal';
  const ready=await (await local({protocol:2,email:'viewer@example.test',subject:'viewer',tools,
    idle_recovery:true,consent_id:randomUUID()},{},'/ready')).json();
  const grant={'X-Polaris-Pairing':ready.resume_id};
  const before=relay.status();
  assert.equal((await local(probe)).status,409);
  assert.equal((await local(probe,{'X-Polaris-Pairing':'wrong'})).status,409);
  assert.equal((await (await local(probe,grant)).json()).public_key,proof.public_key);
  assert.deepEqual(relay.status(),before);
  mode='wait';
  const started=new Promise(resolve=>{notify=resolve;});
  const inflight=local(probe,grant);
  await started;
  assert.deepEqual(await (await local(optIn,grant)).json(),{available:false});
  await local({resume_id:ready.resume_id},grant,'/disconnect');
  resume();
  assert.equal((await inflight).status,409);
  assert.equal(relay.status().identity,null);
  console.log('PASS exact route, Host, Origin, bearer, payload, grant binding, bounded concurrency, manual fallback and proof independent of consent.');
} finally { resume?.(); await relay.close(); }
