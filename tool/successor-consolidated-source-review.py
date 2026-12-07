#!/usr/bin/env python3
"""Consolidated read-only source review, no writes to index or production."""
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
    need(len(expected)==16 and len(created)==4,'UNEXPECTED_CHANGESET_INVENTORY')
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
    suites=('ops/ubuntu/deployment/release-policy-cas-regression.py',
            'ops/ubuntu/deployment/release-dispatch-revalidation-regression.py',
            'tool/browsing-pair-broker-result-regression.py',
            'tool/browsing-pair-cutover-regression.py',
            'tool/browsing-pair-host-namespace-alias-regression.py',
            'tool/browsing-pair-witness-churn-regression.py',
            'tool/browsing-pair-successor-integration-regression.py')
    failed=[]
    for suite in suites:
        proc=subprocess.run((sys.executable,'-I','-B',suite),stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True)
        print(suite, 'PASS' if proc.returncode==0 else 'FAIL',flush=True)
        if proc.returncode:failed.append(suite);print(proc.stdout[-12000:],flush=True)
        else:
            print('\n'.join(proc.stdout.rstrip().splitlines()[-4:]),flush=True)
    for name,content in expected.items():
        need(pathlib.Path(name).read_bytes()==content.encode(),'POST_REGRESSION_DRIFT:'+name)
    need(not git('diff','--cached','--name-only','-z'),'INDEX_DRIFT')
    need(not failed,'SOURCE_REGRESSION_FAILED:'+','.join(failed))
    print('SUCCESSOR_CONSOLIDATED_SOURCE_REVIEW_PASS')
    print('SOURCE_ONLY: exact 16-path scope; no commit, merge, install or activation.')
if __name__=='__main__':main()
