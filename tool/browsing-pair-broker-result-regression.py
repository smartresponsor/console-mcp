import copy,hashlib,json,pathlib,runpy,tempfile,types
D=pathlib.Path(__file__).resolve().parent.parent/'ops/ubuntu/deployment'
def need(x,m):
    if not x:raise RuntimeError(m)
def main():
    m=runpy.run_path(str(D/'release-broker.py'));n=m['classify_paired_result'].__globals__
    c='a'*40;r='b'*40;b='c'*40;pin='d'*64
    with tempfile.TemporaryDirectory(prefix='broker-paired-') as td:
        t=pathlib.Path(td);(t/'lock').touch();n['BASE']=t;n['protected']=lambda p:None
        reg={'candidate':c,'rollback':r};raw=json.dumps(reg).encode();(t/'registry.json').write_bytes(raw)
        expected={'pairedJournalBinding':{'guardedRollback':{'sourceSHA':b}},'pairedJournalBindingSha256':pin,'registrySha256':hashlib.sha256(raw).hexdigest()}
        n['deployment_binding']=lambda sha:copy.deepcopy(expected)
        n['paired_validator']=lambda reg:{'validate':lambda journal,reg:need(journal.get('valid') is True,'BAD_JOURNAL')}
        state={'valid':True,'phase':'committed','decision':'committed','binding':expected['pairedJournalBinding'],'bindingSha256':pin}
        runtime={'activeState':'active','loadedRelease':c,'pid':'123'}
        n['registry_status']=lambda:{'runtime':dict(runtime)}
        def classify(result=None):
            (t/'transaction.json').write_text(json.dumps(state))
            return m['classify_paired_result'](expected,c,result or {'ok':True,'exitCode':0})
        q=classify();need(q['ok'] and q['pairedDisposition']=='activated','COMMIT')
        q=classify({'ok':False,'exitCode':1});need(not q['ok'] and q['pairedDisposition']=='review_required','NONZERO_COMMIT')
        state.update(phase='rolled_back',decision='rolled_back');runtime['loadedRelease']=b
        q=classify();need(not q['ok'] and q['pairedDisposition']=='rolled_back','ROLLBACK_NOT_ACTIVATION')
        q=classify({'ok':False,'exitCode':1});need(q['pairedDisposition']=='rolled_back','ROLLBACK_NONZERO')
        runtime['loadedRelease']=r;need(classify()['pairedDisposition']=='review_required','WRONG_ROLLBACK')
        state.update(phase='pending',decision=None);need(classify()['status']=='RELEASE_PAIRED_RECOVERY_REQUIRED','PENDING')
        state['valid']=False;need(classify()['status']=='RELEASE_PAIRED_RESULT_UNVERIFIED','INVALID')
        state['valid']=True;state['bindingSha256']='e'*64;need(classify()['status']=='RELEASE_PAIRED_JOURNAL_BINDING_DRIFT','WRONG_BINDING')
        state['bindingSha256']=pin;n['deployment_binding']=lambda sha:{}
        need(classify()['status']=='RELEASE_TRANSACTION_SUPERSEDED','SUPERSEDED')
        try:m['exact_json'](b'{"a":1,"a":2}')
        except ValueError:pass
        else:raise RuntimeError('DUPLICATE_JSON')
    print('PAIR_BROKER_RESULT_REGRESSION_PASS')
if __name__=='__main__':main()
