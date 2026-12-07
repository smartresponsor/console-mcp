#!/usr/bin/env python3
"""Integrate current master into an already signed successor without touching checkout/index.
Owner explicitly signs the resulting tree; publication is fast-forward only."""
import argparse,os,re,subprocess,tempfile
from pathlib import Path
OLD='fd7b96d0471de0dc8e431082d5b998b013a6a960'
OLD_TREE='096ec102e00dfeaa30267408522ee0ba150049dc'
BASE='b5e465e17a066c23f6fcccb528a4212f0fc4b099'
BRANCH='fix/canonical-repo-runtime-20261205'
SIGNER='SHA256:Bt2B2CF6uL5A9VwIjUkPfzIr48lT0Eqv5rvo2Oj4rWo'
def need(ok,reason):
    if not ok:raise RuntimeError(reason)
def main():
    p=argparse.ArgumentParser();p.add_argument('--integrate',action='store_true');a=p.parse_args()
    need(a.integrate and os.getuid()==os.geteuid()==1000,'EXPLICIT_OWNER_INTEGRATION_REQUIRED')
    def g(*args):return subprocess.check_output(('git','--no-replace-objects','--no-optional-locks','-c','core.hooksPath=/dev/null','-c','core.fsmonitor=false',*args))
    def ref(*args):
        v=g('rev-parse',*args).decode().strip()
        need(re.fullmatch('[a-f0-9]{40}',v),'GIT_IDENTITY')
        return v
    root=Path(g('rev-parse','--show-toplevel').decode().strip())
    os.chdir(root)
    need(root==Path('/home/alex/smartresponse/mcp/console-mcp'),'CANONICAL_REPO_REQUIRED')
    need(ref('HEAD')==OLD and ref(OLD+'^{tree}')==OLD_TREE,'SIGNED_HEAD_DRIFT')
    key=Path.home()/'.ssh/id_ed25519_git_signing';pub=key.with_suffix('.pub')
    need(subprocess.check_output(('ssh-keygen','-lf',str(pub)),text=True).split()[1]==SIGNER,'OWNER_SIGNER_DRIFT')
    fields=pub.read_text().split();need(len(fields)>=2 and fields[0]=='ssh-ed25519','SIGNER_FORMAT')
    subprocess.run(('git','fetch','origin','master',BRANCH),check=True)
    need(ref('refs/remotes/origin/'+BRANCH)==OLD,'REMOTE_SUCCESSOR_MOVED')
    master=ref('refs/remotes/origin/master')
    need(subprocess.run(('git','merge-base','--is-ancestor',BASE,master)).returncode==0,'MASTER_ANCESTRY_DRIFT')
    need(master!=BASE,'NO_MASTER_ADVANCE')
    def changed(a,b):
        return set(g('diff','--name-only','-z','--no-renames',a,b).split(b'\0'))-{b''}
    delta=changed(BASE,master)
    ancestor=g('merge-base',OLD,master).decode().strip()
    ours=changed(ancestor,OLD);theirs=changed(ancestor,master)
    overlap=ours&theirs
    need(not overlap,'OVERLAPPING_PATHS_REVIEW_REQUIRED:'+repr(sorted(overlap)))
    result=subprocess.run(('git','--no-replace-objects','merge-tree','--write-tree',OLD,master),capture_output=True,text=True)
    need(result.returncode==0,'MERGE_TREE_CONFLICT:'+result.stdout[-4000:]+result.stderr[-1000:])
    tree=result.stdout.strip()
    need(re.fullmatch('[a-f0-9]{40}',tree),'MERGE_TREE_OUTPUT')
    need(changed(OLD,tree)==theirs and changed(master,tree)==ours,'MERGE_SCOPE_DRIFT')
    for path in sorted(theirs):
        n=os.fsdecode(path)
        need(g('ls-tree','-z',master,'--',n)==g('ls-tree','-z',tree,'--',n),'MASTER_MEMBER_DRIFT:'+n)
    for path in sorted(ours):
        n=os.fsdecode(path)
        need(g('ls-tree','-z',OLD,'--',n)==g('ls-tree','-z',tree,'--',n),'SUCCESSOR_MEMBER_DRIFT:'+n)
    before_head=ref('HEAD')
    status=g('status','--porcelain=v1','-z','--untracked-files=all')
    index=g('ls-files','--stage','-z')
    with tempfile.TemporaryDirectory(prefix='successor-signer-') as tmp:
        allow=Path(tmp)/'allowed-signers';allow.write_text('dev@smartresponsor.com '+fields[0]+' '+fields[1]+'\n');allow.chmod(0o600)
        opts=('-c','gpg.format=ssh','-c','gpg.ssh.allowedSignersFile='+str(allow),'-c','user.signingkey='+str(key))
        g(*opts,'verify-commit',OLD)
        signed=g(*opts,'commit-tree','-S',tree,'-p',OLD,'-p',master,'-m','Integrate current canonical master into qualified guarded successor').decode().strip()
        need(re.fullmatch('[a-f0-9]{40}',signed),'SIGNED_INTEGRATION_IDENTITY')
        need(ref(signed+'^{tree}')==tree,'SIGNED_INTEGRATION_TREE')
        parents=g('show','-s','--format=%P',signed).decode().strip().split()
        need(parents==[OLD,master],'SIGNED_INTEGRATION_PARENTS')
        g(*opts,'verify-commit',signed)
        need(g(*opts,'show','-s','--format=%G?%n%GF',signed).decode().strip().splitlines()==['G',SIGNER],'SIGNED_INTEGRATION_SIGNATURE')
    need(ref('HEAD')==before_head and g('ls-files','--stage','-z')==index and g('status','--porcelain=v1','-z','--untracked-files=all')==status,'LOCAL_CHECKOUT_DRIFT')
    remote=dict((n,v) for v,n in (line.split() for line in g('ls-remote','--refs','origin','refs/heads/master','refs/heads/'+BRANCH).decode().splitlines()))
    need(remote.get('refs/heads/master')==master and remote.get('refs/heads/'+BRANCH)==OLD,'REMOTE_REF_DRIFT')
    print('INTEGRATED_MASTER',master,flush=True)
    print('INTEGRATED_TREE',tree,flush=True)
    print('SIGNED_INTEGRATION_COMMIT',signed,flush=True)
    print('MASTER_CHANGED_PATHS',len(delta),flush=True)
    subprocess.run(('git','push','origin',signed+':refs/heads/'+BRANCH),check=True)
    need(ref('HEAD')==before_head and g('ls-files','--stage','-z')==index and g('status','--porcelain=v1','-z','--untracked-files=all')==status,'LOCAL_CHECKOUT_DRIFT')
    print('SUCCESSOR_SIGNED_MASTER_INTEGRATION_PASS',signed,flush=True)
    print('LOCAL_HEAD_INDEX_WORKTREE_UNCHANGED; NO_BUILD_OR_ACTIVATION',flush=True)
if __name__=='__main__':main()
