#!/usr/bin/python3
"""One explicit owner recovery intervention: quarantine two exact stale pathnames.
No journal or policy edit; no service start; no alternate lifecycle controller.
"""
import os,stat,fcntl,hashlib,json,runpy,contextlib,time
from pathlib import Path
B=Path('/opt/console-mcp-deploy')
REG='b675901cb17d48a4d5b54e14bc869194ea9f037ac6a045f7f31e9da5bbc288be'
TX='67b8b9a2c3854ebdb590860b582fd46c'
G='259edd7c5c3e4d75a9824d09ead01cb6'
NAMES={'/run/console-mcp-network/network.sock':691603,'/run/console-mcp-looping/looping.sock':691604}
def need(ok,msg):
    if not ok:raise RuntimeError(msg)
def h(raw):return hashlib.sha256(raw).hexdigest()
def read(p):
    with os.fdopen(os.open(p,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK),'rb') as f:
        a=os.fstat(f.fileno());need(stat.S_ISREG(a.st_mode) and a.st_uid==0 and a.st_nlink==1 and not a.st_mode&0o022 and a.st_size<=4*1024*1024,'RECOVERY_FILE_CUSTODY')
        raw=f.read(a.st_size+1);z=os.fstat(f.fileno());q=p.lstat()
        sig=lambda s:(s.st_dev,s.st_ino,s.st_size,s.st_mtime_ns,s.st_ctime_ns,s.st_mode,s.st_uid,s.st_nlink)
        need(len(raw)==a.st_size and sig(a)==sig(z)==sig(q),'RECOVERY_FILE_DRIFT')
        return raw
def stamp(s):return (s.st_dev,s.st_ino,s.st_uid,s.st_gid,s.st_mode,s.st_nlink,s.st_ctime_ns)
def main():
    import sys
    need(os.getuid()==os.geteuid()==0 and sys.flags.isolated and sys.argv[1:]==['--quarantine'],'EXPLICIT_ROOT_QUARANTINE_REQUIRED')
    with contextlib.ExitStack() as stack:
        for n in ('broker.lock','lock'):
            f=stack.enter_context(os.fdopen(os.open(B/n,os.O_RDONLY|os.O_NOFOLLOW),'rb'))
            fcntl.flock(f,fcntl.LOCK_EX|fcntl.LOCK_NB)
            a=os.fstat(f.fileno());q=(B/n).lstat()
            need(stat.S_ISREG(a.st_mode) and a.st_uid==0 and a.st_nlink==1 and not a.st_mode&0o022 and (a.st_dev,a.st_ino)==(q.st_dev,q.st_ino),'RECOVERY_LOCK_CUSTODY')
            if n=='lock':lock=f
        rr=read(B/'registry.json');need(h(rr)==REG,'RECOVERY_REGISTRY_PIN')
        r=json.loads(rr);hashes=r['operatorHashes']
        for name,pin in hashes.items():need(h(read(B/name))==pin,'RECOVERY_OPERATOR:'+name)
        def mod(n):return runpy.run_path(str(B/n),run_name='stale_socket_witness_'+n)
        root=mod('browsing-pair-root-session.py')
        root['declared_operator_scope'](read(B/'prepare.py'),hashes)
        deploy=mod('deploy.py');cut=mod('browsing-pair-cutover.py')
        s=root['RootSession'](lock,r,deploy);stack.callback(s.close)
        helper=mod('admission-lock.py');release=mod('browsing-pair-release-fence.py');service=mod('browsing-pair-host-service.py')
        s.release_fence=stack.enter_context(release['exclusive_session'](helper,helper['production_boundary'](),lambda:release['require_retired'](service['empty'])))
        j=s.bind_transaction(cut['validate'],recover=True);b=j['binding']
        need(j['phase']=='pending' and j['direction']=='rollback' and j['decision'] is None and j['intent']=='restart_legacy' and j['completed']==['quiesce','drain_worker','stop_worker','restore_config'] and b['checkpoint'].endswith('-'+G),'RECOVERY_JOURNAL_SCOPE')
        rawtx=read(B/'broker-transactions'/(TX+'.json'));tx=json.loads(rawtx)
        need(tx['state']=='review_required' and tx['deploymentBinding']['pairedJournalBinding']==b and tx['evidence']['activate']['automaticRetryAllowed'] is False,'RECOVERY_BROKER_RECEIPT')
        host=mod('browsing-pair-fixed-host.py')['factory'](s,b,cut,deploy)
        mod('browsing-pair-activation-admission.py')['admit_recovery'](s,b,j)
        parentfd=os.open('/run',os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW);stack.callback(os.close,parentfd)
        need(os.fstat(parentfd).st_uid==0 and not os.fstat(parentfd).st_mode&0o022,'RECOVERY_RUN_CUSTODY')
        entries={}
        for path,ino in NAMES.items():
            p=Path(path);fd=os.open(p.parent.name,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW,dir_fd=parentfd);stack.callback(os.close,fd)
            v=os.fstat(fd);baseline=host.boundary.baseline[str(p.parent)]
            need((v.st_dev,v.st_ino,v.st_uid,v.st_gid,stat.S_IMODE(v.st_mode))==tuple(baseline[k] for k in ('dev','ino','uid','gid','mode')),'RECOVERY_DIRECTORY_PIN')
            q=os.stat(p.name,dir_fd=fd,follow_symlinks=False)
            need(stat.S_ISSOCK(q.st_mode) and q.st_ino==ino and q.st_dev==v.st_dev and q.st_uid==993 and q.st_gid==1001 and stat.S_IMODE(q.st_mode)==0o660 and q.st_nlink==1,'RECOVERY_SOCKET_PIN:'+path)
            entries[path]=(fd,p.name,stamp(q))
        print('RECOVERY_QUARANTINE_REVIEW',json.dumps(dict(transactionId=TX,journalSha256=h(read(B/'transaction.json')),brokerReceiptSha256=h(rawtx),paths=NAMES,action='rename_only_no_unlink',historicalReplayAllowed=False),sort_keys=True),flush=True)
        with os.fdopen(os.open('/dev/tty',os.O_RDWR|os.O_NOCTTY),'r+b',buffering=0) as tty:
            tty.write(b'Authorize quarantine of these two exact stale sockets? Type YES: ')
            need(tty.readline().strip()==b'YES','RECOVERY_NOT_APPROVED')
        print('Verifying original activation binding, producer exclusion, namespace descriptors and replay hold',flush=True)
        need(host.ops.switch.absent('console-mcp.service') and host.ops.switch.absent('browser-mcp-worker.service'),'RECOVERY_RUNTIME_NOT_ABSENT')
        need(host.verify_maintenance_authority(b) and host.verify_recovery_identity(b) and host.verify_replay_hold(G,b),'RECOVERY_HOLD')
        need(host.assert_excluded(G,b) and host.verify_no_old_unix_descriptors(b,G,'rollback'),'RECOVERY_EXCLUSION')
        need(s.read()==j and read(B/'broker-transactions'/(TX+'.json'))==rawtx,'RECOVERY_STATE_DRIFT')
        need(host.ops.switch.absent('console-mcp.service') and host.ops.switch.absent('browser-mcp-worker.service'),'RECOVERY_RUNTIME_DRIFT')
        for p,(fd,n,pin) in entries.items():need(stamp(os.stat(n,dir_fd=fd,follow_symlinks=False))==pin and (os.fstat(fd).st_dev,os.fstat(fd).st_ino)==(Path(p).parent.lstat().st_dev,Path(p).parent.lstat().st_ino),'RECOVERY_SOCKET_DRIFT')
        dest='console-mcp-stale-sockets-'+G
        os.mkdir(dest,0o700,dir_fd=parentfd)
        out=os.open(dest,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW,dir_fd=parentfd);stack.callback(os.close,out)
        v=os.fstat(out);need(v.st_uid==0 and stat.S_IMODE(v.st_mode)==0o700 and all(os.fstat(x[0]).st_dev==v.st_dev for x in entries.values()),'RECOVERY_QUARANTINE_CUSTODY')
        for p,(fd,n,pin) in entries.items():
            need(stamp(os.stat(n,dir_fd=fd,follow_symlinks=False))==pin and s.read()==j,'RECOVERY_PRE_RENAME_DRIFT')
            # Fresh root-only directory: destination names cannot preexist.
            need(not os.path.lexists('/run/'+dest+'/'+n),'RECOVERY_DESTINATION_EXISTS')
            os.rename(n,n,src_dir_fd=fd,dst_dir_fd=out)
            q=os.stat(n,dir_fd=out,follow_symlinks=False)
            need(stamp(q)[:-1]==pin[:-1] and not os.path.lexists(p),'RECOVERY_QUARANTINE_POST')
            os.fsync(fd);os.fsync(out)
            print('QUARANTINED',p,q.st_ino,flush=True)
        os.fsync(parentfd)
        need(s.read()==j and host.verify_replay_hold(G,b) and host.verify_cold_tcp_fence(b,G) and host.verify_unix_startup_marker(b,G),'RECOVERY_FENCE_POST')
        print('RECOVERY_STALE_UNIX_QUARANTINE_PASS','/run/'+dest,flush=True)
if __name__=='__main__':main()
