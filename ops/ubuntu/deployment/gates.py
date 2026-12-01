#!/usr/bin/python3
import calendar,hashlib,json,os,pathlib,re,socket,subprocess,sys,time,urllib.request,runpy,stat,math
STORE_SELECTOR = runpy.run_path(str(pathlib.Path(__file__).with_name('release-store-selector.py')))['store']
B=pathlib.Path('/opt/console-mcp-deploy');L=pathlib.Path('/home/alex/smartresponse/mcp/console-mcp')
def show(unit,prop):return subprocess.check_output(['/usr/bin/systemctl','show',unit,'--value','-p',prop],text=True).strip()
def env(pid):return dict(x.split('=',1) for x in pathlib.Path(f'/proc/{pid}/environ').read_bytes().decode().split('\0') if '=' in x)

class NoRedirect(urllib.request.HTTPRedirectHandler):
 def redirect_request(self,req,fp,code,msg,headers,newurl):return None
def loopback_opener():
 return urllib.request.build_opener(urllib.request.ProxyHandler({}),NoRedirect())

def rpc(pid,port,name,args=None):
 e=env(pid); headers={'Authorization':'Bearer '+e['CONSOLE_MCP_BEARER_TOKEN'],'Content-Type':'application/json','Accept':'application/json, text/event-stream'}
 def request(body):
  import signal
  method=body['method'];expected=body.get('id')
  budget=30 if name=='write.web.browser.bind' and method=='tools/call' else 10
  req=urllib.request.Request(f'http://127.0.0.1:{port}/mcp',data=json.dumps(body).encode(),headers=headers)
  opener=loopback_opener()
  def expired(signum,frame):raise TimeoutError('MCP RPC deadline')
  previous=signal.getsignal(signal.SIGALRM)
  if signal.getitimer(signal.ITIMER_REAL)!=(0.0,0.0):raise RuntimeError('existing RPC deadline timer')
  signal.signal(signal.SIGALRM,expired)
  started=time.monotonic()
  try:
   signal.setitimer(signal.ITIMER_REAL,budget)
   print(f'MCP_GATE_RPC_START tool={name} method={method}',file=sys.stderr,flush=True)
   with opener.open(req,timeout=budget) as r:
    if r.headers.get('Mcp-Session-Id'):headers['Mcp-Session-Id']=r.headers['Mcp-Session-Id']
    if expected is None:
     if r.status!=202:raise RuntimeError('MCP notification not accepted')
     return {}
    if 'text/event-stream' in r.headers.get('Content-Type',''):
     size=0;parts=[]
     while True:
      line=r.readline(1048577-size);size+=len(line)
      if size>1048576:raise RuntimeError('MCP response size limit')
      if not line:raise RuntimeError('MCP response ended before matching event')
      line=line.rstrip(b'\r\n')
      if not line:
       if not parts:continue
       event=json.loads(b'\n'.join(parts));parts=[]
       if isinstance(event,dict) and event.get('id')==expected:return event
      elif line==b'data' or line.startswith(b'data:'):
       value=line[5:] if line.startswith(b'data:') else b''
       parts.append(value[1:] if value.startswith(b' ') else value)
    raw=r.read(1048577)
    if len(raw)>1048576:raise RuntimeError('MCP response size limit')
    event=json.loads(raw)
    if not isinstance(event,dict) or event.get('id')!=expected:raise RuntimeError('MCP response ID mismatch')
    return event
  except Exception as exc:
   raise RuntimeError(f'MCP RPC failed: tool={name} method={method} cause={type(exc).__name__}') from exc
  finally:
   signal.setitimer(signal.ITIMER_REAL,0)
   signal.signal(signal.SIGALRM,previous)
   print(f'MCP_GATE_RPC_END tool={name} method={method} elapsed={time.monotonic()-started:.3f}s',file=sys.stderr,flush=True)
 hello=request({'jsonrpc':'2.0','id':1,'method':'initialize','params':{'protocolVersion':'2024-11-05','capabilities':{},'clientInfo':{'name':'deployment-gate','version':'1'}}})
 if isinstance(hello.get('result',{}).get('protocolVersion'),str):headers['MCP-Protocol-Version']=hello['result']['protocolVersion']
 request({'jsonrpc':'2.0','method':'notifications/initialized'})
 if name is None:
  result=request({'jsonrpc':'2.0','id':2,'method':'tools/list','params':{}})
  if 'error' in result or type(result.get('result')) is not dict:raise RuntimeError('SANDBOX_CATALOG_RESPONSE')
  return catalog_names(result['result'])
 out=request({'jsonrpc':'2.0','id':2,'method':'tools/call','params':{'name':name,'arguments':args or {}}})
 if 'error' in out:raise RuntimeError('MCP RPC error')
 text=out['result']['content'][0]['text']
 try:return json.loads(text)
 except ValueError:return {'ok':False,'nonJsonToolError':text[:1200]}
def catalog_names(result):
 if type(result) is not dict or result.get('nextCursor') is not None:raise RuntimeError('SANDBOX_CATALOG_INCOMPLETE')
 entries=result.get('tools')
 if type(entries) is not list or not 3<=len(entries)<=1000:raise RuntimeError('SANDBOX_CATALOG_SIZE')
 names=[]
 for item in entries:
  name=item.get('name') if type(item) is dict else None
  if type(name) is not str or not re.fullmatch(r'[A-Za-z0-9_.-]{1,128}',name):raise RuntimeError('SANDBOX_CATALOG_NAME')
  names.append(name)
 if len(set(names))!=len(names):raise RuntimeError('SANDBOX_CATALOG_DUPLICATE')
 if not {'read_.system.console.health','read_.system.console.describe','read_.repo.workspace.status'}.issubset(names):raise RuntimeError('SANDBOX_CATALOG_REQUIRED')
 return sorted(names)

def expected_catalog(tree):
 p=tree/'policy/console-tool-admission.json'
 # The caller first verifies the independently sealed release inventory.
 with p.open('rb') as f:raw=f.read(2097153)
 if len(raw)>2097152:raise RuntimeError('SANDBOX_CATALOG_POLICY_SIZE')
 data=json.loads(raw)
 if type(data) is not dict or data.get('schemaVersion')!=1 or data.get('id')!='console-tool-admission' or data.get('status')!='active':raise RuntimeError('SANDBOX_CATALOG_POLICY')
 declarations=data.get('declarations')
 if type(declarations) is not list or len(declarations)>1000:raise RuntimeError('SANDBOX_CATALOG_POLICY')
 if any(type(row) is not dict or type(row.get('name')) is not str or type(row.get('consumers')) is not list or row.get('lifecycle') not in ('experimental','admitted','deprecated','retired') for row in declarations):raise RuntimeError('SANDBOX_CATALOG_POLICY')
 if len({row['name'] for row in declarations})!=len(declarations):raise RuntimeError('SANDBOX_CATALOG_POLICY_DUPLICATE')
 return catalog_names({'tools':[{'name':row['name']} for row in declarations if row['lifecycle']!='retired' and 'codex' in row['consumers']]})

def catalog_witness(names,expected):
 observed=catalog_names({'tools':[{'name':n} for n in names]})
 if observed!=expected:raise RuntimeError('SANDBOX_CATALOG_PROJECTION_DRIFT')
 return {'authenticatedMcpSmoke':True,'advertisedToolCount':len(observed),'advertisedCatalogSha256':proof_digest(observed)}

def agent(op,**kw):
 request_id='deployment-gates'
 request=dict(version=1,requestId=request_id,operation=op,**kw)
 try:
  p=subprocess.run(['/usr/sbin/runuser','-u','alex','--','/usr/bin/setpriv','--no-new-privs','/usr/bin/python3','-I',str(L/'ops/ubuntu/script/desktop-agent-client.py')],input=json.dumps(request),text=True,capture_output=True,timeout=20,check=False)
 except subprocess.TimeoutExpired:
  return {'ok':False,'status':'DESKTOP_AGENT_CLIENT_TIMEOUT','reason':'CLIENT_TIMEOUT','requestId':request_id}
 except OSError:
  return {'ok':False,'status':'DESKTOP_AGENT_CLIENT_UNAVAILABLE','reason':'CLIENT_EXEC_FAILED','requestId':request_id}
 if p.returncode != 0:
  return {'ok':False,'status':'DESKTOP_AGENT_CLIENT_FAILED','reason':'CLIENT_EXIT_NONZERO','requestId':request_id,'exitCode':p.returncode}
 try:
  result=json.loads(p.stdout)
 except (TypeError,ValueError):
  return {'ok':False,'status':'DESKTOP_AGENT_INVALID_RESPONSE','reason':'RESPONSE_NOT_JSON','requestId':request_id}
 if not isinstance(result,dict) or result.get('requestId') != request_id:
  return {'ok':False,'status':'DESKTOP_AGENT_INVALID_RESPONSE','reason':'RESPONSE_ID_MISMATCH','requestId':request_id}
 return result
def browser_processes():
 rows={}
 for port in (9223,9224):
  out=subprocess.check_output(['/usr/bin/ss','-ltnpH','sport = :'+str(port)],text=True)
  pids=sorted(set(re.findall(r'pid=(\d+)',out)));assert len(pids)==1,'CDP listener owner ambiguous'
  p=pathlib.Path('/proc')/pids[0];stat=p.joinpath('stat').read_text();fields=stat[stat.rfind(')')+2:].split()
  rows[str(port)]={'pid':int(pids[0]),'startTicks':fields[19],'uid':p.stat().st_uid}
 return rows
def session_targets(targets):
 # Page IDs are attachment identities. Child iframe/JS-worker IDs naturally churn
 # without closing or replacing any page, browser or authenticated worker service.
 pages=sorted((x['id'],x['type']) for x in targets if x['type']=='page')
 if len({x[0] for x in pages})!=len(pages):raise RuntimeError('ambiguous page target identity')
 return pages

def browser():
 result={'cdp':{},'windows':[],'services':{}}
 opener=loopback_opener()
 for port in (9223,9224):
  with opener.open(f'http://127.0.0.1:{port}/json/list',timeout=5) as response:data=json.load(response)
  with opener.open(f'http://127.0.0.1:{port}/json/version',timeout=5) as response:ver=json.load(response)
  result['cdp'][str(port)]={'targets':session_targets(data),'instance':ver['webSocketDebuggerUrl']}
 w=agent('window-inventory');assert w['ok']
 result['windows']=sorted((x['windowId'],x['pid']) for x in w['windows'] if 'edge' in x.get('wmClass','').lower())
 for unit in ('console-mcp-browser.service','console-mcp-visible-worker.service','console-mcp-grants-browser.service','console-mcp-grants-web-worker.service'):
  assert show(unit,'ActiveState')=='active';assert not show(unit,'BindsTo');assert not show(unit,'PartOf')
  result['services'][unit]=show(unit,'MainPID')
 return json.loads(json.dumps(result))
def queue_pid_snapshot(pid):
 if not isinstance(pid,int) or isinstance(pid,bool) or pid<=0:return {'pidPresentAtScan':False,'pidStartTicks':None,'pidState':None,'pidSnapshotError':'INVALID_PID'}
 proc=pathlib.Path('/proc')/str(pid)
 try:
  stat=proc.joinpath('stat').read_text()
  end=stat.rfind(')')
  if end<0 or stat[:stat.find(' ')]!=str(pid):raise ValueError('malformed proc stat')
  fields=stat[end+2:].split()
  if len(fields)<20 or not fields[19].isdigit():raise ValueError('short or malformed proc stat')
  return {'pidPresentAtScan':True,'pidStartTicks':fields[19],'pidState':fields[0],'pidSnapshotError':None}
 except FileNotFoundError:
  return {'pidPresentAtScan':False,'pidStartTicks':None,'pidState':None,'pidSnapshotError':'PID_DISAPPEARED'}
 except (OSError,ValueError) as error:
  return {'pidPresentAtScan':proc.exists(),'pidStartTicks':None,'pidState':None,'pidSnapshotError':type(error).__name__}

def queue_stamp(s):
 return (s.st_dev,s.st_ino,s.st_mode,s.st_uid,s.st_gid,s.st_nlink,s.st_size,s.st_mtime_ns,s.st_ctime_ns)

def queue_open_dir(parent,name):
 # Directory descriptors anchor subsequent reads. Never follow a metadata symlink.
 before=os.stat(name,dir_fd=parent,follow_symlinks=False)
 if not stat.S_ISDIR(before.st_mode):raise RuntimeError('QUEUE_DIRECTORY_UNTRUSTED')
 fd=os.open(name,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW|os.O_CLOEXEC,dir_fd=parent)
 try:
  if queue_stamp(os.fstat(fd))!=queue_stamp(before):raise RuntimeError('QUEUE_DIRECTORY_DRIFT')
  return fd
 except BaseException:
  os.close(fd);raise

def queue_read_record(parent,name):
 before=os.stat(name,dir_fd=parent,follow_symlinks=False)
 if not stat.S_ISREG(before.st_mode) or before.st_nlink!=1 or not 0<before.st_size<=1048576:
  raise RuntimeError('QUEUE_RECORD_UNTRUSTED')
 fd=os.open(name,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK|os.O_CLOEXEC,dir_fd=parent)
 with os.fdopen(fd,'rb') as stream:
  if queue_stamp(os.fstat(fd))!=queue_stamp(before):raise RuntimeError('QUEUE_RECORD_DRIFT')
  raw=stream.read(1048577)
  if len(raw)!=before.st_size or queue_stamp(os.fstat(fd))!=queue_stamp(before) or queue_stamp(os.stat(name,dir_fd=parent,follow_symlinks=False))!=queue_stamp(before):
   raise RuntimeError('QUEUE_RECORD_DRIFT')
 def unique(pairs):
  result={}
  for k,v in pairs:
   if k in result:raise ValueError('QUEUE_DUPLICATE_KEY')
   result[k]=v
  return result
 def invalid(_):raise ValueError('QUEUE_NONFINITE_JSON')
 data=json.loads(raw,object_pairs_hook=unique,parse_constant=invalid)
 if type(data) is not dict or not isinstance(data.get('status'),str) or not data['status']:
  raise RuntimeError('QUEUE_RECORD_SCHEMA')
 return data

def queue_snapshot(engine_root,source_root,*,max_entries=200000,deadline_seconds=90):
 # This is a bounded observation, not a producer-admission lock.
 report={'checked':0,'active':[],'activeDetails':[],'staleDeadProcessRecords':[],
         'managedServerRecords':[],'unverifiedTerminalRecords':[],
         'coverage':'engine task and enumerated workspace command/powershell/managed runtime records only',
         'producerExclusionVerified':False}
 end=time.monotonic()+deadline_seconds
 visited=0
 excluded={'.git','node_modules','tmp','var','browser','profiles','.cache','.config','.console-mcp'}
 def entries(fd):
  nonlocal visited
  # scandir on an opened directory, bounded before allocating an unbounded list.
  names=[]
  with os.scandir(fd) as scan:
   for item in scan:
    visited+=1
    if visited>max_entries or time.monotonic()>end:raise RuntimeError('QUEUE_INVENTORY_BUDGET_EXCEEDED')
    names.append((item.name,item.is_dir(follow_symlinks=False)))
  return sorted(names)
 def subdir(fd,name,callback):
  child=queue_open_dir(fd,name)
  try:
   first=queue_stamp(os.fstat(child))
   membership=entries(child)
   callback(child)
   if entries(child)!=membership:raise RuntimeError('QUEUE_DIRECTORY_MEMBERSHIP_DRIFT')
   if queue_stamp(os.fstat(child))!=first or queue_stamp(os.stat(name,dir_fd=fd,follow_symlinks=False))!=first:
    raise RuntimeError('QUEUE_DIRECTORY_DRIFT')
  finally:os.close(child)
 def record(fd,name,label,kind):
  data=queue_read_record(fd,name);report['checked']+=1
  status=data['status'];pid=data.get('pid')
  if pid is not None and (type(pid) is not int or pid<0):raise RuntimeError('QUEUE_PID_INVALID')
  terminal=status in {'succeeded','failed','stopped','timed_out','completed','cancelled','canceled','done'}
  if terminal:
   # A label alone cannot establish that a detached command exited.
   if kind!='engine' and (data.get('processExitObserved') is not True or data.get('outputPersistenceVerified') is not True or data.get('dispatchPhase')=='recovery_required'):
    report['unverifiedTerminalRecords'].append(label)
   return
  snapshot=queue_pid_snapshot(pid)
  snapshot['pidIdentity']='UNVERIFIABLE'
  if snapshot['pidSnapshotError'] is None:
   try:
    started=calendar.timegm(time.strptime(data['startedAt'][:19],'%Y-%m-%dT%H:%M:%S'))
    uptime=float(pathlib.Path('/proc/uptime').read_text().split()[0])
    delta=time.time()-uptime+int(snapshot['pidStartTicks'])/os.sysconf('SC_CLK_TCK')-started
    snapshot['pidStartDeltaSeconds']=round(delta,3)
    snapshot['pidIdentity']='PLAUSIBLE' if -2<=delta<=60 else 'MISMATCH_OR_AMBIGUOUS'
   except (KeyError,TypeError,ValueError,OSError,OverflowError):pass
  if snapshot['pidSnapshotError']=='PID_DISAPPEARED':report['staleDeadProcessRecords'].append(label)
  report['active'].append(label)
  report['activeDetails'].append({'path':label,'status':status,'pid':pid,**snapshot})
 def managed(fd,name,label):
  # Even pending/malformed markers prevent release; no content or PID needed.
  os.stat(name,dir_fd=fd,follow_symlinks=False)
  report['managedServerRecords'].append(label)
 def runs(fd,label,kind):
  for name,isdir in entries(fd):
   if not isdir:raise RuntimeError('QUEUE_RUN_DIRECTORY_UNTRUSTED')
   subdir(fd,name,lambda d:record(d,'state.json',label+'/'+name+'/state.json',kind))
 def metadata(fd,label):
  for name,_ in entries(fd):
   if name in ('command-run','powershell-script-run'):
    subdir(fd,name,lambda d,n=name:runs(d,label+'/'+n,n))
   elif name=='mobile-edge-server.json' or (name.startswith('local-php-server-') and name.endswith('.json')):
    managed(fd,name,label+'/'+name)
 def gallery(fd,label):
  for name,_ in entries(fd):
   if name=='server.json':managed(fd,name,label+'/'+name)
 def source(fd,label,depth=0):
  if depth>128:raise RuntimeError('QUEUE_INVENTORY_DEPTH_EXCEEDED')
  for name,isdir in entries(fd):
   if name=='.console-mcp':subdir(fd,name,lambda d:metadata(d,label+'/'+name))
   elif name=='var':
    def scan_var(d):
     for n,_ in entries(d):
      if n=='.visual-gallery':subdir(d,n,lambda gd:gallery(gd,label+'/var/'+n))
    subdir(fd,name,scan_var)
   elif isdir and name not in excluded:subdir(fd,name,lambda d,n=name:source(d,label+'/'+n,depth+1))
 def engine(fd):
  for name,_ in entries(fd):
   if name.endswith('.json'):record(fd,name,str(engine_root)+'/'+name,'engine')
 for root,callback in [(engine_root,engine),(source_root,lambda d:source(d,str(source_root)))]:
  fd=queue_open_dir(None,root)
  try:
   first=queue_stamp(os.fstat(fd));membership=entries(fd);callback(fd)
   if entries(fd)!=membership:raise RuntimeError('QUEUE_ROOT_MEMBERSHIP_DRIFT')
   if queue_stamp(os.fstat(fd))!=first or queue_stamp(os.stat(root,follow_symlinks=False))!=first:
    raise RuntimeError('QUEUE_ROOT_DRIFT')
  finally:os.close(fd)
 report['at']=time.time()
 return report

def queue():
 report=queue_snapshot(pathlib.Path('/var/lib/console-mcp/run/engine/task'),pathlib.Path('/home/alex/smartresponse'))
 (B/'queue-last.json').write_text(json.dumps(report,indent=2))
 if report['active'] or report['managedServerRecords'] or report['unverifiedTerminalRecords']:
  raise RuntimeError('task queue not empty or ownership unresolved; evidence: '+str(B/'queue-last.json'))


def verify_browser_snapshot(reg):
 identities=browser_processes();assert identities==json.loads((B/'browser-processes.json').read_text()),'CDP process identity drift'
 actual=browser();assert actual==json.loads((B/'browser-baseline.json').read_text()),'browser/worker identity drift'
 assert len(actual['windows'])==reg['expectedWindowCount'],'native window baseline count changed'
 assert sum(sum(t[1]=='page' for t in c['targets']) for c in actual['cdp'].values())==reg['expectedPageCount'],'page baseline count changed'
 return actual
def process_identity(pid):
 if type(pid) is not int or pid<=0:raise RuntimeError('INCUMBENT_PROCESS_INVALID')
 def sample():
  boot=pathlib.Path('/proc/sys/kernel/random/boot_id').read_text().strip()
  raw=pathlib.Path(f'/proc/{pid}/stat').read_text()
  fields=raw[raw.rfind(')')+2:].split()
  if not re.fullmatch('[a-f0-9-]{36}',boot) or len(fields)<20 or fields[0] in ('Z','X','x') or not fields[19].isdigit() or int(fields[19])<=0:
   raise RuntimeError('INCUMBENT_PROCESS_INVALID')
  return {'bootId':boot,'startTicks':fields[19]}
 first=sample()
 if first!=sample():raise RuntimeError('INCUMBENT_PROCESS_DRIFT')
 return first

def proof_digest(value):
 return hashlib.sha256(json.dumps(value,sort_keys=True,separators=(',',':'),allow_nan=False).encode()).hexdigest()

def sandbox_record(role):
 if role not in ('candidate','rollback'):raise RuntimeError('SANDBOX_ROLE')
 name='sandbox-result.json' if role=='candidate' else 'rollback-sandbox-result.json'
 base=os.open(B,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
 try:
  root=os.fstat(base)
  if root.st_uid!=0 or root.st_mode&0o022:raise RuntimeError('SANDBOX_ROOT_CUSTODY')
  before=os.stat(name,dir_fd=base,follow_symlinks=False)
  if not stat.S_ISREG(before.st_mode) or before.st_uid!=0 or before.st_nlink!=1 or stat.S_IMODE(before.st_mode)!=0o600 or not 0<before.st_size<=1048576:raise RuntimeError('SANDBOX_MEMBER_CUSTODY')
  stamp=lambda s:(s.st_dev,s.st_ino,s.st_mode,s.st_uid,s.st_gid,s.st_nlink,s.st_size,s.st_mtime_ns,s.st_ctime_ns)
  fd=os.open(name,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK,dir_fd=base)
  with os.fdopen(fd,'rb') as f:
   if stamp(os.fstat(f.fileno()))!=stamp(before):raise RuntimeError('SANDBOX_MEMBER_DRIFT')
   raw=f.read(1048577)
   if len(raw)!=before.st_size or stamp(os.fstat(f.fileno()))!=stamp(before) or stamp(os.stat(name,dir_fd=base,follow_symlinks=False))!=stamp(before):raise RuntimeError('SANDBOX_MEMBER_DRIFT')
  def unique(pairs):
   result={}
   for k,v in pairs:
    if k in result:raise ValueError('SANDBOX_DUPLICATE_JSON')
    result[k]=v
   return result
  def invalid(_):raise ValueError('SANDBOX_NONFINITE_JSON')
  value=json.loads(raw,object_pairs_hook=unique,parse_constant=invalid)
  if type(value) is not dict:raise RuntimeError('SANDBOX_SCHEMA')
  return value
 finally:os.close(base)

def verify_sandbox_set(reg,incumbent,manifests,candidate,rollback,now):
 def require(ok,reason):
  if not ok:raise RuntimeError(reason)
 require(type(candidate) is dict and type(rollback) is dict,'SANDBOX_SCHEMA')
 require(type(incumbent) is dict and incumbent.get('pid')==reg['oldPid'] and incumbent.get('release')==reg['rollback'] and incumbent.get('registryFingerprint')==reg['rollbackRegistryFingerprint'],'SANDBOX_INCUMBENT')
 identity=incumbent.get('processIdentity')
 require(type(identity) is dict and type(identity.get('bootId')) is str and re.fullmatch('[a-f0-9-]{36}',identity['bootId']) is not None and type(identity.get('startTicks')) is str and identity['startTicks'].isdigit() and int(identity['startTicks'])>0,'SANDBOX_PROCESS_IDENTITY')
 run=candidate.get('validationId')
 require(type(run) is str and re.fullmatch('[a-f0-9]{32}',run) is not None,'SANDBOX_VALIDATION_ID')
 require(candidate.get('rollbackProofSha256')==proof_digest(rollback),'SANDBOX_ROLLBACK_PIN')
 for role,proof in [('candidate',candidate),('rollback',rollback)]:
  require(proof.get('passed') is True and proof.get('validationId')==run and proof.get('checkpoint')==reg['checkpoint'] and proof.get('sourceSHA')==reg['sourceSHA'] and proof.get(role)==reg[role] and proof.get('incumbent')==incumbent and proof.get('registrySha256')==proof_digest(reg),'SANDBOX_BINDING')
  at=proof.get('at')
  require(type(at) in (int,float) and math.isfinite(at) and 0<=now-at<600,'SANDBOX_FRESHNESS')
  require(type(proof.get('pid')) is int and proof['pid']>0 and proof['pid']!=reg['oldPid'],'SANDBOX_PROBE_PID')
  require(type(proof.get('registryFingerprint')) is str and bool(proof['registryFingerprint']) and proof.get('buildFingerprint')==manifests[role]['buildFingerprint'],'SANDBOX_BUILD')
  expected=manifests[role]['expectedCatalog']
  require(type(expected) is list and proof.get('authenticatedMcpSmoke') is True and type(proof.get('advertisedToolCount')) is int and proof['advertisedToolCount']==len(expected) and proof.get('advertisedCatalogSha256')==proof_digest(expected),'SANDBOX_CATALOG_BINDING')
  if role=='rollback':require(proof['registryFingerprint']==reg['rollbackRegistryFingerprint'],'SANDBOX_ROLLBACK_REGISTRY')
  if reg.get('browsingPair') is not None:
   for key in ('browsingPair','browsingRuntimePlan','guardedRollback','maintenanceBootstrap'):
    require(proof.get(key)==reg[key],'SANDBOX_PAIRED_BINDING')
   expected=reg['candidate'] if role=='candidate' else reg['guardedRollback']['sourceSHA']
   require(proof.get('runtimeSHA')==expected,'SANDBOX_PAIRED_RUNTIME')
 require(rollback['at']<=candidate['at'],'SANDBOX_OBSERVATION_ORDER')
 return candidate

def pinned_controller(name,reg):
 if name not in ('prepare.py','deploy.py'):raise RuntimeError('SANDBOX_OPERATOR_SCOPE')
 path=B/name;s=path.lstat()
 if not stat.S_ISREG(s.st_mode) or s.st_uid!=0 or s.st_nlink!=1 or s.st_mode&0o022 or hashlib.sha256(path.read_bytes()).hexdigest()!=reg.get('operatorHashes',{}).get(name):
  raise RuntimeError('SANDBOX_OPERATOR_PIN')
 return runpy.run_path(str(path),run_name='sandbox_pinned_controller')

def restart_candidate_check(deploy):
 unit='console-mcp-candidate-check.service'
 deploy['ctl']('restart',unit)
 if show(unit,'ActiveState')!='active':
  raise RuntimeError('SANDBOX_CANDIDATE_CHECK_INACTIVE')
 pid=show(unit,'MainPID')
 if not re.fullmatch('[1-9][0-9]*',pid):
  raise RuntimeError('SANDBOX_CANDIDATE_CHECK_PID_UNKNOWN')
 return int(pid)

def main():
 mode=sys.argv[1];pid=int(show('console-mcp.service','MainPID'));reg=json.loads((B/'registry.json').read_text())
 if mode=='rollback':
  # After a reboot the GUI/browser PIDs may legitimately differ or be unavailable.
  # Never turn that observation into an endless loop of runtime restarts.
  expected=json.loads((STORE_SELECTOR(B)/reg['rollback']/'release.json').read_text())['buildFingerprint']
  h=None
  for i in range(20):
   try:h=rpc(pid,3334,'read_.system.console.health');break
   except Exception:time.sleep(1)
  assert h and h.get('ok') and h.get('pid')==pid and h.get('buildFingerprint')==expected
  preserved=False
  try:preserved=browser()==json.loads((B/'browser-baseline.json').read_text()) and browser_processes()==json.loads((B/'browser-processes.json').read_text())
  except Exception:pass
  result={'pid':pid,'buildFingerprint':expected,'health_verified':True,'browser_preservation_verified':preserved,'at':time.time()}
  (B/'rollback-health.json').write_text(json.dumps(result,indent=2));print(json.dumps(result));print('GATES_PASS_ROLLBACK');return
 if mode=='baseline':
  (B/'browser-baseline.json').write_text(json.dumps(browser(),indent=2));print('BROWSER_BASELINE_SAVED');return
 if mode!='rollback':queue()
 actual=verify_browser_snapshot(reg)
 assert not show('console-mcp.service','BindsTo');assert not show('console-mcp.service','PartOf')
 if mode=='pre':
  for name in ('console-mcp.service','dropins'):
   saved=B/'checkpoints'/reg['checkpoint']/name
   current=pathlib.Path('/etc/systemd/system')/('console-mcp.service' if name=='console-mcp.service' else 'console-mcp.service.d')
   if saved.is_file():assert saved.read_bytes()==current.read_bytes(),'unit drift'
   else:
    for f in saved.glob('*.conf'):assert f.read_bytes()==(current/f.name).read_bytes(),'override drift'
  assert (B/'checkpoints'/reg['checkpoint']/'environment').read_bytes()==pathlib.Path('/etc/console-mcp/console-mcp.env').read_bytes(),'environment drift'
  prep=pinned_controller('prepare.py',reg);dep=pinned_controller('deploy.py',reg)
  s=prep['admit_sandbox'](reg,dep,globals())
  # Refresh the actual service sandbox: native visibility and independent inert lease test.
  try:
   probe=restart_candidate_check(dep)
   health=rpc(probe,reg['probePort'],'read_.system.console.health')
   manifest=json.loads((STORE_SELECTOR(B)/reg['candidate']/'release.json').read_text())
   assert manifest['sourceCommit']==reg['sourceSHA'] and health['buildFingerprint']==manifest['buildFingerprint']
   assert health['canonicalRegistryFingerprint']==s['registryFingerprint'],'candidate command registry drift'
   if prep['admit_sandbox'](reg,dep,globals())!=s:raise RuntimeError('SANDBOX_PRE_EFFECT_DRIFT')
   result=rpc(probe,reg['probePort'],'write.web.browser.bind',{'browserSession':'visible','targetId':(B/'target-id').read_text().strip()})
   assert result.get('ok') and result.get('status')=='WEB_TARGET_BOUND',str(result.get('nonJsonToolError','sandbox browser bind failed'))
   assert result['visible_session']['visibility_verified'] and result['visible_session']['user_interaction_ready']
   # Browser inventory must remain stable through the test.
   assert browser()==actual
   queue()
  finally:
   if reg.get('browsingPair') is not None:
    subprocess.run(['/usr/bin/systemctl','stop','console-mcp-candidate-check.service'],check=True,timeout=60,stdout=subprocess.DEVNULL)
    assert show('console-mcp-candidate-check.service','ActiveState')=='inactive'
    assert show('console-mcp-candidate-check.service','MainPID')=='0'
    assert show('console-mcp-candidate-check.service','Job')==''
 elif mode in ('post','rollback'):
  expected=json.loads((STORE_SELECTOR(B)/reg['candidate' if mode=='post' else 'rollback']/'release.json').read_text())['buildFingerprint']
  h=None
  for i in range(20):
   try:h=rpc(pid,3334,'read_.system.console.health');break
   except Exception:time.sleep(1)
  assert h['ok'] and h['pid']==pid and h['buildFingerprint']==expected
  if mode=='post':
   proof=sandbox_record('candidate')
   if proof.get('checkpoint')!=reg['checkpoint'] or proof.get('registrySha256')!=proof_digest(reg) or proof.get('passed') is not True:raise RuntimeError('SANDBOX_POST_BINDING')
   assert h['canonicalRegistryFingerprint']==proof['registryFingerprint'],'production command registry drift'
  assert env(pid).get('CONSOLE_MCP_INTERACTIVE_UID')=='1000'
  if mode=='post':
   target=(B/'target-id').read_text().strip()
   assert agent('verify',targetId=target)['ok']
   binds=[]
   for i in range(2):
    result=rpc(pid,3334,'write.web.browser.bind',{'browserSession':'visible','targetId':target})
    assert result['ok'] and result['status']=='WEB_TARGET_BOUND'
    assert result['visible_session']['visibility_verified'] and result['visible_session']['user_interaction_ready']
    binds.append({'ok':True,'targetId':target,'status':result['status']})
   (B/'live-bind-acceptance.json').write_text(json.dumps(binds,indent=2))
  assert browser()==actual
  print(json.dumps({'newPid':pid,'buildFingerprint':h['buildFingerprint']}))
 else:raise RuntimeError('invalid gate mode')
 print('GATES_PASS_'+mode.upper())
if __name__=='__main__':main()
