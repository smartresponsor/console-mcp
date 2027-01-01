import {constants,openSync,closeSync,fstatSync,lstatSync,readSync,realpathSync} from "node:fs";
export function readGitCredential(unit:"git-owner.service"|"git-facade.service"):string {
 const dir="/run/credentials/"+unit;
 if(process.env.CREDENTIALS_DIRECTORY!==dir || realpathSync(dir)!==dir)throw Error("GIT_CREDENTIAL_DIRECTORY");
 const d=lstatSync(dir);
 if(!d.isDirectory()||d.uid!==0||(d.mode&0o022)!==0)throw Error("GIT_CREDENTIAL_DIRECTORY");
 const p=dir+"/git-owner-token",fd=openSync(p,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 try{
 const s=fstatSync(fd);
 if(!s.isFile()||s.nlink!==1||s.uid!==0||![0o400,0o440].includes(s.mode&0o777)||s.size!==64)throw Error("GIT_CREDENTIAL_FILE");
 const b=Buffer.alloc(64);let n=0;while(n<64){const k=readSync(fd,b,n,64-n,null);if(!k)break;n+=k;}
 const t=b.toString("utf8");b.fill(0);
 const end=lstatSync(p);
 if(n!==64||!/^([a-f0-9]{64})$/.test(t)||end.ino!==s.ino||end.dev!==s.dev)throw Error("GIT_CREDENTIAL_FORMAT");
 return t;
 }finally{closeSync(fd);}
}
