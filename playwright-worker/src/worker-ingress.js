import fs from 'node:fs';
export const MARKER='/var/lib/console-mcp-deployment-quiesce';
// The production call site uses the fixed path and root UID. Parameters exist
// solely for the isolated filesystem regression, not environment overrides.
export function readWorkerIngressMarker(path=MARKER,uid=0) {
  let fd;
  try {
    fd=fs.openSync(path,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
  } catch(error) {
    return error.code==='ENOENT'?{state:'open'}:{state:'unavailable'};
  }
  try {
    const a=fs.fstatSync(fd,{bigint:true});
    if(!a.isFile()||a.uid!==BigInt(uid)||a.nlink!==1n||(a.mode&0o022n)!==0n||a.size!==33n)return {state:'unavailable'};
    const raw=Buffer.alloc(34);
    const count=fs.readSync(fd,raw,0,raw.length,0);
    const b=fs.fstatSync(fd,{bigint:true}),c=fs.lstatSync(path,{bigint:true});
    const same=(x,y)=>['dev','ino','uid','mode','nlink','size','mtimeNs','ctimeNs'].every(k=>x[k]===y[k]);
    if(count!==33||!same(a,b)||!same(a,c))return {state:'unavailable'};
    const value=raw.subarray(0,count).toString('latin1');
    return /^[a-f0-9]{32}\n$/.test(value)?{state:'quiescing',generation:value.slice(0,-1)}:{state:'unavailable'};
  }catch{return {state:'unavailable'};}
  finally{fs.closeSync(fd);}
}
