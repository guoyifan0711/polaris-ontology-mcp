import {execFile} from 'node:child_process';
import {createHash, createPublicKey, verify} from 'node:crypto';
import {existsSync} from 'node:fs';
import {homedir} from 'node:os';
import {isAbsolute, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const helper = fileURLToPath(new URL('./device-proof.ps1',import.meta.url));
const profile = resolve(process.env.POLARIS_MCP_RUNTIME_DIR || process.env.CODEX_HOME || join(homedir(),'.codex')).toLowerCase();
// The profile is stable across plugin versions. No profile identifier is sent
// to the Site. The Windows user context is enforced by the CNG provider.
const keyName = 'Polaris.Ontology.MCP.Device.v1.' + createHash('sha256').update(profile).digest('hex');

export function powerShellPath() {
  if (process.platform !== 'win32') return undefined;
  const candidates = [
    process.env.ProgramFiles && join(process.env.ProgramFiles,'PowerShell','7','pwsh.exe'),
    join(homedir(),'.cache','codex-runtimes','codex-primary-runtime','dependencies','native','powershell','pwsh.exe'),
    process.env.SystemRoot && join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),
  ];
  return candidates.find(path=>path && isAbsolute(path) && existsSync(path));
}

// Only fixed arguments reach PowerShell. A blocked or unavailable helper
// leaves the existing manual pairing flow intact.
export async function windowsDeviceProof(message, enroll, name=keyName) {
  const executable = powerShellPath();
  if (!executable || (name !== keyName && !/^Polaris\.Ontology\.MCP\.Device\.v1\.Test\.[0-9a-f]{32}$/.test(name))) return null;
  const env = {};
  for (const key of ['SystemRoot','WINDIR','ProgramFiles','ProgramData','USERPROFILE','LOCALAPPDATA','APPDATA','TMP','TEMP',
    'PSExecutionPolicyPreference','__PSLockdownPolicy']) {
    if (process.env[key]) env[key]=process.env[key];
  }
  return new Promise(resolveProof => {
    const child = execFile(executable,['-NoLogo','-NoProfile','-NonInteractive','-File',helper],
      {windowsHide:true, shell:false, timeout:5000, maxBuffer:2048, encoding:'utf8',env},(error,stdout)=>{
        if (error) return resolveProof(null);
        const [public_key,signature] = stdout.trim().split(/\r?\n/);
        resolveProof({public_key,signature});
      });
    child.stdin.on('error',()=>resolveProof(null));
    child.stdin.end([name,enroll === true ? '1' : '0',message.toString('base64'),''].join('\n'));
  });
}

// Verify the provider response and copy just the two public, fixed-size fields.
export function verifiedProof(message, value) {
  try {
    const {public_key,signature} = value;
    if (typeof public_key !== 'string' || typeof signature !== 'string' ||
        public_key.length !== 88 || signature.length !== 88) return null;
    const point = Buffer.from(public_key,'base64');
    const signed = Buffer.from(signature,'base64');
    if (point.length !== 65 || point[0] !== 4 || signed.length !== 64 ||
        point.toString('base64') !== public_key || signed.toString('base64') !== signature) return null;
    const key = createPublicKey({format:'jwk',key:{kty:'EC',crv:'P-256',
      x:point.subarray(1,33).toString('base64url'),y:point.subarray(33).toString('base64url')}});
    if (!verify('sha256',message,{key,dsaEncoding:'ieee-p1363'},signed)) return null;
    return {public_key,signature};
  } catch { return null; }
}
