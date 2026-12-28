import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import tls from 'node:tls';
import { saveConfig, getConfigPath, type ServerConfig } from './config.js';
import { readAsset, saveAsset, type AssetKind } from './assets.js';
import { protect, unprotect } from './vault.js';

type Ports = Pick<ServerConfig,'apiPort'|'tcpPort'|'udpPort'|'livekitPort'>;
export type ArchiveJob = { type:'spoke-archive'; base:string; file:string; password:string;
  restore?: {ports:Ports; fingerprints:string[]} };
const magic = Buffer.from('SPOKE01\n');
const limit = 64*1024*1024;
const identity = (base:string) => path.join(base,'vc-tls','identity.private.json');
const read = (file:string,max:number) => {
  const stat=fs.lstatSync(file);
  if (!stat.isFile() || stat.size > max) throw new Error();
  return fs.readFileSync(file);
};
const keyFor = (password:string, salt:Buffer) =>
  crypto.scryptSync(password,salt,32,{N:65536,r:8,p:2,maxmem:96*1024*1024});
function assets(c:ServerConfig) {
  const files = new Map<string,AssetKind>();
  const add = (name:string|undefined,kind:AssetKind) => {
    if (!name) return;
    if (typeof name !== 'string' || !/^[a-f0-9]{64}\.(gif|webp)$/.test(name)) throw new Error();
    files.set(name,kind);
  };
  add(c.serverIcon,'server');
  add(c.ownerStyle.icon,'role');
  for(const badge of c.badges) add(badge.icon,'role');
  for(const p of Object.values(c.profiles)) {
    add(p.avatar,'avatar'); add(p.banner,'banner'); add(p.animatedAvatar,'gif');
  }
  return files;
}
function pack(base:string,password:string) {
  // Read only. Export must not rotate expired invitations or change the source.
  const raw = JSON.parse(read(getConfigPath(base),4*1024*1024).toString('utf8').replace(/^\uFEFF/,''));
  const {protectedSecrets,...settings} = raw;
  if (settings.tls || settings.turn || !protectedSecrets) throw new Error();
  const config = {...settings,...unprotect<object>(protectedSecrets)} as ServerConfig;
  const {cert,protectedKey}=JSON.parse(read(identity(base),65536).toString('utf8'));
  const {key}=unprotect<{key:string}>(protectedKey);
  tls.createSecureContext({cert,key});
  const images:Record<string,string>={};
  let size=0;
  for (const token of assets(config).keys()) {
    const asset=readAsset(base,token);
    if (!asset || (size+=asset.size)>44*1024*1024) throw new Error();
    images[token]=read(asset.file,asset.size).toString('base64');
  }
  const salt=crypto.randomBytes(16), iv=crypto.randomBytes(12);
  const cipher=crypto.createCipheriv('aes-256-gcm',keyFor(password,salt),iv);
  cipher.setAAD(magic);
  const content=cipher.update(JSON.stringify({config,cert,key,images}),'utf8');
  const end=cipher.final();
  return Buffer.concat([magic,salt,iv,cipher.getAuthTag(),content,end]);
}
function unpack(file:string,password:string) {
  const bytes=read(file,limit);
  if(bytes.length<=52 || !bytes.subarray(0,8).equals(magic)) throw new Error();
  const cipher=crypto.createDecipheriv('aes-256-gcm',keyFor(password,bytes.subarray(8,24)),bytes.subarray(24,36));
  cipher.setAAD(magic);
  cipher.setAuthTag(bytes.subarray(36,52));
  const decoded=Buffer.concat([cipher.update(bytes.subarray(52)),cipher.final()]);
  return JSON.parse(decoded.toString('utf8'),(k,v)=>{
    if (['__proto__','constructor','prototype'].includes(k)) throw new Error();
    return v;
  });
}
export function archive(job:ArchiveJob) {
  const {base,file,password,restore}=job;
  if(typeof password !== 'string' || password.trim().length<12 || password.length>256) throw new Error();
  if (!restore) {
    const bytes=pack(base,password);
    if(bytes.length>limit) throw new Error();
    // Never overwrite an existing backup.
    fs.writeFileSync(file,bytes,{flag:'wx',flush:true,mode:0o600});
    return {ok:true};
  }
  const {config:c,cert,key,images}=unpack(file,password);
  if(typeof cert!=='string'||typeof key!=='string'||typeof c?.serverName!=='string'||!c.serverName.trim()||
     c.serverName.length>48||c.tls||c.turn||c.protectedSecrets||!Array.isArray(c.rooms)||!c.rooms.length||
     c.rooms.length>20 || c.rooms.some((r:any)=>typeof r?.id!=='string'||typeof r?.name!=='string')||
     !Array.isArray(c.badges)||!Array.isArray(c.restrictions)||!Array.isArray(c.history)||
     !Number.isSafeInteger(c.expires)||!['password','admin','owner','apiKey','apiSecret','mediaKey'].every(k=>
       typeof c[k]==='string' && /^[!-~]{12,96}$/.test(c[k]))) throw new Error();
  tls.createSecureContext({cert,key});
  const fingerprint=new crypto.X509Certificate(cert).fingerprint256.replaceAll(':','').toLowerCase();
  if(restore.fingerprints.includes(fingerprint)) return {duplicate:true};
  // This is a private staging directory. Never use a path from the archive.
  for(const [token,kind] of assets(c)) {
    if(saveAsset(base,kind,images[token])!==token) throw new Error();
  }
  const config:ServerConfig={...c,...restore.ports,bindIp:'auto'};
  fs.mkdirSync(path.dirname(identity(base)),{recursive:true});
  fs.writeFileSync(identity(base),JSON.stringify({cert,protectedKey:protect({key})}),{flag:'wx',flush:true,mode:0o600});
  saveConfig(getConfigPath(base),config);
  return {ok:true,name:config.serverName,fingerprint};
}
