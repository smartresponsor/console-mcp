#!/usr/bin/env python3
"""Owner SSH only: exact scoped signed commit. No push or production mutation."""
import ast,hashlib,json,os,pathlib,stat,subprocess,sys
BASE="b5e465e17a066c23f6fcccb528a4212f0fc4b099"
ARTIFACTS=[["ebc154e701abfae0d3d3ce28b465b973dd1504d2","successor-native-canonical-review.py","41227dad216a2d3f12979dd610b72e17b6954b6f"],["c698c5757e1bb4aa190eb83905a28fd235b252bb","successor-bridge-replay-review.py","9f28f0af6098c8e03e2c1732e9f8bb1ab54f7a9a"],["ad2fa292426b8ac77b998e5e5a257e4bca72179d","successor-controller-review-v2.py","79c86fed4255da522fd21b74e59787d526706a30"],["2c2b050b5c60761e2cbdab29fc87f96469abe964","successor-native-publication-review.py","2e806889823ea8e194d77e9ff92a48a7ae19abb3"],["efcfac87ac27903626613352ba1cc36394d49878","successor-terminal-owner-review.py","634d04819e5cdc967d902a4d4cc40e11a79c5315"],["15c39671df71a78f82d68b937385a94ead7b3ea5","successor-terminal-acquire-review-v2.py","9f0cf1340aebce3da676edac8420c32bfadabbf9"],["4c0906027c12d5b32eaeedf765e6ebb4ec7a5e2a","successor-protected-publication-review.py","e582b59c532108ce890f5050dcc6fd034cc40d46"],["57ecefa2ef1da1fc29ee203ca9d698b0f5ca0af7","successor-integrated-fixture-review-v2.py","dce8c10b7b9ce86562d0bd52e0003fa1d295bef4"]]
def git(*args,input=None):
    return subprocess.check_output(('git',*args),input=input)
def need(ok,reason):
    if not ok:raise RuntimeError(reason)
def main():
    need(os.getuid()==os.geteuid()!=0,'OWNER_NONROOT_REQUIRED')
    os.chdir(git('rev-parse','--show-toplevel').decode().strip())
    need(git('rev-parse','HEAD^{tree}')==git('rev-parse',BASE+'^{tree}')
         and git('rev-parse','origin/master').decode().strip()==BASE,'BASE_DRIFT')
    expected={};created=set()
    for commit,name,blob in ARTIFACTS:
        data=git('show',commit+':tool/'+name)
        need(git('hash-object','--stdin',input=data).decode().strip()==blob,'DELIVERY_BLOB_DRIFT:'+name)
        tree=ast.parse(data)
        values={}
        for n in tree.body:
            if isinstance(n,ast.Assign) and len(n.targets)==1 and isinstance(n.targets[0],ast.Name):
                k=n.targets[0].id
                if k in ('BASE','EDITS','REPLACEMENTS','TEST','TEST_SOURCE','SOURCE'):
                    values[k]=ast.literal_eval(n.value)
        need(values['BASE']==BASE,'ARTIFACT_BASE_DRIFT:'+name)
        for path,old,new in values.get('EDITS',values.get('REPLACEMENTS',[])):
            if path not in expected:expected[path]=git('show',BASE+':'+path).decode()
            need(expected[path].count(old)==1,'EXACT_ANCHOR_DRIFT:'+path)
            expected[path]=expected[path].replace(old,new,1)
        for key in ('TEST_SOURCE','SOURCE'):
            if key in values:
                path=values['TEST'];need(path not in expected,'NEW_FILE_COLLISION:'+path)
                expected[path]=values[key];created.add(path)
    need(len(expected)==18 and len(created)==4,'UNEXPECTED_CHANGESET_INVENTORY')
    inventory={}
    for name,content in sorted(expected.items()):
        p=pathlib.Path(name);s=p.lstat()
        need(stat.S_ISREG(s.st_mode) and not p.is_symlink(),'TARGET_TYPE:'+name)
        need(p.read_bytes()==content.encode(),'TARGET_BYTES_DRIFT:'+name)
        compile(content,name,'exec')
        inventory[name]=hashlib.sha256(content.encode()).hexdigest()
    subprocess.run(('git','diff','--check','--',*sorted(expected)),check=True)
    staged=git('diff','--cached','--name-only','-z')
    need(not staged,'INDEX_NOT_EMPTY: preserve existing staged changes')
    print('=== EXACT SUCCESSOR SOURCE INVENTORY ===',flush=True)
    print(json.dumps(inventory,indent=2,sort_keys=True),flush=True)
    print('SOURCE_INVENTORY_SHA256',hashlib.sha256(json.dumps(inventory,sort_keys=True,separators=(',',':')).encode()).hexdigest(),flush=True)
    # Only the owner SSH filesystem view is authorized for writes.
    # Refuse a changed branch, index, signer or upstream before staging.
    branch='fix/canonical-repo-runtime-20261205'
    parent='4e1e46249514d2df2c571c207bba268c13a18219'
    need(git('branch','--show-current').decode().strip()==branch,'BRANCH_DRIFT')
    need(git('rev-parse','HEAD').decode().strip()==parent,'HEAD_DRIFT')
    need(git('rev-parse','origin/'+branch).decode().strip()==parent,'UPSTREAM_DRIFT')
    subprocess.run(('git','merge-base','--is-ancestor',parent,BASE),check=True)
    key=pathlib.Path.home()/'.ssh/id_ed25519_git_signing'
    pub=key.with_suffix('.pub')
    fingerprint=subprocess.check_output(('ssh-keygen','-lf',str(pub)),text=True).split()[1]
    need(fingerprint=='SHA256:Bt2B2CF6uL5A9VwIjUkPfzIr48lT0Eqv5rvo2Oj4rWo','SIGNER_DRIFT')
    paths=sorted(expected)
    for name in paths:
        need(pathlib.Path(name).read_bytes()==expected[name].encode(),'PRE_STAGE_DRIFT:'+name)
    subprocess.run(('git','add','--',*paths),check=True)
    need(set(git('diff','--cached','--name-only','-z').decode().strip('\0').split('\0'))==set(paths),'STAGED_SCOPE_DRIFT')
    for name in paths:
        need(git('show',':'+name)==expected[name].encode(),'STAGED_BYTES_DRIFT:'+name)
        if name not in created:
            oldmode=git('ls-tree',parent,'--',name).split()[0]
            newmode=git('ls-files','--stage','--',name).split()[0]
            need(oldmode==newmode,'STAGED_MODE_DRIFT:'+name)
    subprocess.run(('git','diff','--cached','--check'),check=True)
    staged_tree=git('write-tree').decode().strip()
    print('EXACT_STAGED_TREE',staged_tree,flush=True)
    subprocess.run(('git','-c','gpg.format=ssh','-c','user.signingkey='+str(key),
                    'commit','-S','-m','Complete guarded terminal successor deployment contract'),check=True)
    commit=git('rev-parse','HEAD').decode().strip()
    need(git('rev-parse','HEAD^').decode().strip()==parent,'COMMIT_PARENT_DRIFT')
    need(git('rev-parse','HEAD^{tree}').decode().strip()==staged_tree,'COMMIT_TREE_DRIFT')
    need(set(git('diff','--name-only','-z',parent,commit).decode().strip('\0').split('\0'))==set(paths),'COMMIT_SCOPE_DRIFT')
    for name in paths:
        need(git('show',commit+':'+name)==expected[name].encode(),'COMMIT_BYTES_DRIFT:'+name)
    import tempfile
    fields=pub.read_text().strip().split()
    need(len(fields)>=2 and fields[0]=='ssh-ed25519','SIGNER_PUBLIC_FORMAT')
    with tempfile.TemporaryDirectory(prefix='successor-signer-') as directory:
        allowed=pathlib.Path(directory)/'allowed_signers'
        allowed.write_text('dev@smartresponsor.com '+fields[0]+' '+fields[1]+'\n')
        allowed.chmod(0o600)
        subprocess.run(('git','-c','gpg.format=ssh','-c','gpg.ssh.allowedSignersFile='+str(allowed),
                        'verify-commit',commit),check=True)
    need(not git('diff','--cached','--name-only','-z'),'POST_COMMIT_INDEX_DRIFT')
    print('SIGNED_SUCCESSOR_COMMIT_PASS',commit,flush=True)
    print('TREE',staged_tree,flush=True)
    print('LOCAL_COMMIT_ONLY: no push, merge, install or activation.',flush=True)
if __name__=='__main__':main()
