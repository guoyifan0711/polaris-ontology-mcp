// A local launch preference, never a login credential or pairing secret.
// Scope it to the Windows user, Codex profile and installation. A different
// plugin version must be allowed to open a browser by the user again.
import {createHash,randomUUID} from 'node:crypto';
import {lstatSync,mkdirSync,readFileSync,renameSync,unlinkSync,writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join,resolve} from 'node:path';

const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const profile=resolve(process.env.POLARIS_MCP_RUNTIME_DIR || process.env.CODEX_HOME || join(homedir(),'.codex'));
const directory=join(process.env.POLARIS_MCP_RUNTIME_DIR || process.env.LOCALAPPDATA || join(homedir(),'.cache'),
  'polaris-wake-'+hash([import.meta.url,homedir(),profile.toLowerCase()]).slice(0,24));
const file=join(directory,'enabled');
export const wakeBinding=(origin,identity,publicKey)=>identity?.email && identity.subject && publicKey ?
  hash(['polaris-wake-v1',origin,identity.email,identity.subject,publicKey]) : null;
function validDirectory(){
  const info=lstatSync(directory);
  return info.isDirectory()&&!info.isSymbolicLink();
}
function read(path){
  const info=lstatSync(path);
  if(!info.isFile()||info.size!==64||info.isSymbolicLink())return null;
  const value=readFileSync(path,'utf8');
  return /^[a-f0-9]{64}$/.test(value)?value:null;
}
export const wakeSetting={
  get(){
    try{return validDirectory()?read(file):null;}catch{return null;}
  },
  set(value){
    if(!/^[a-f0-9]{64}$/.test(value??''))return false;
    try{
      mkdirSync(directory,{recursive:true,mode:0o700});
      if(!validDirectory())return false;
      writeFileSync(file,value,{flag:'wx',mode:0o600});
    }catch{/* An existing setting cannot be replaced by a different pairing. */}
    return this.get()===value;
  },
  // Reserve once before opening a window, even across overlapping clients.
  // Only a successful fresh account + device verification may re-arm it.
  take(expected){
    const held=join(directory,randomUUID()+'.used');
    try{
      if(!expected||this.get()!==expected)return false;
      renameSync(file,held);
      try{return read(held)===expected;}finally{unlinkSync(held);}
    }catch{return false;}
  },
};
