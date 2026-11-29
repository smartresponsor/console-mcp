"""Generation-bound cold TCP fence component, not a standalone controller.

Call only inside the existing root deployment lock, after exact authorization.
No generic root exception, no firewall flush, no browser restart.
Host callers must supply independent namespace, Unix, and process exclusion
witnesses. The cold fence does NOT permit network diagnostics through it.
"""
import hashlib,json,os,re,subprocess
from pathlib import Path
PORTS=(3333,3334,3335,8791,8793,8797,9222,9223,9224,9230,53446,53447)
NFT='/usr/sbin/nft'
def require(ok,reason):
    if not ok:raise RuntimeError(reason)
def table(g):
    require(type(g) is str and re.fullmatch('[a-f0-9]{32}',g),'HOST_FENCE_GENERATION')
    return 'cmcp_maintenance_'+g
def render(g,ports):
    name=table(g)
    require(type(ports) in (list,tuple) and all(type(p) is int for p in ports) and tuple(ports)==PORTS,'HOST_FENCE_PORT_SCOPE')
    p=', '.join(map(str,ports))
    # INPUT reaches host-local addresses from other namespaces/interfaces.
    # OUTPUT restricts only local destinations, not remote ports of same number.
    # No UID exception: cloudflared currently connects as root.
    return ('table inet '+name+' {\n'
            ' chain ingress {\n  type filter hook input priority -150; policy accept;\n'
            '  tcp dport { '+p+' } reject with tcp reset\n }\n'
            ' chain egress {\n  type filter hook output priority -150; policy accept;\n'
            '  fib daddr type local tcp dport { '+p+' } reject with tcp reset\n }\n}\n').encode()
def digest(raw):return hashlib.sha256(raw).hexdigest()
def identity():
    return (Path('/proc/sys/kernel/random/boot_id').read_text().strip(),os.readlink('/proc/self/ns/net'),os.readlink('/proc/1/ns/net'))
def invoke(args,raw=None):
    p=subprocess.run([NFT]+args,input=raw,capture_output=True,timeout=10)
    if p.returncode:raise RuntimeError('HOST_FENCE_NFT_FAILURE:'+str(p.returncode))
    return p.stdout
def normalized(value):
    # Only remove nft-assigned handles and metainfo. Preserve all rule semantics
    # and order; no dynamic counters are present in the cold fence.
    if isinstance(value,list):return [normalized(x) for x in value if not (isinstance(x,dict) and 'metainfo' in x)]
    if isinstance(value,dict):return {k:normalized(v) for k,v in value.items() if k!='handle'}
    return value
def canonical(value):
    return json.dumps(normalized(value),sort_keys=True,separators=(',',':')).encode()
class ColdFence:
    def __init__(self,binding,g,host_plan,authority,identity_fn=identity,runner=invoke):
        self.b=binding;self.g=g;self.authority=authority;self.ident=identity_fn;self.run=runner
        require(type(host_plan) is bytes and digest(host_plan)==binding['maintenanceBootstrap']['externalFencePlanSha256'],'HOST_FENCE_PLAN_PIN')
        self.plan=json.loads(host_plan)
        require(self.plan['inventory']['bootId']==binding['maintenanceBootstrap']['bootId'],'HOST_FENCE_BOOT_BINDING')
        self.ports=self.plan['plan']['tcp']['ports'];self.raw=render(g,self.ports)
        require(binding['checkpoint'].endswith('-'+g),'HOST_FENCE_CHECKPOINT')
    def guard(self):
        require(self.authority(self.b,self.g) is True,'HOST_FENCE_AUTHORITY')
        boot,net,host=self.ident()
        require(boot==self.b['maintenanceBootstrap']['bootId'] and net==host,'HOST_FENCE_NAMESPACE')
    def inventory(self):
        self.guard()
        v=json.loads(self.run(['-j','list','tables']))
        return [x['table'] for x in v['nftables'] if 'table' in x]
    def snapshot(self):
        self.guard()
        v=json.loads(self.run(['-j','list','table','inet',table(self.g)]))
        items=normalized(v)['nftables']
        require(len(items)==5,'HOST_FENCE_KERNEL_RULE_COUNT')
        tables=[x['table'] for x in items if 'table' in x]
        chains=[x['chain'] for x in items if 'chain' in x]
        rules=[x['rule'] for x in items if 'rule' in x]
        require(len(tables)==1 and tables[0].get('family')=='inet' and tables[0].get('name')==table(self.g),'HOST_FENCE_KERNEL_TABLE')
        require(len(chains)==2 and {c.get('name') for c in chains}=={'ingress','egress'},'HOST_FENCE_KERNEL_CHAINS')
        for c in chains:
            require(c.get('family')=='inet' and c.get('table')==table(self.g) and c.get('type')=='filter' and c.get('hook')==('input' if c['name']=='ingress' else 'output') and c.get('prio')==-150 and c.get('policy')=='accept','HOST_FENCE_KERNEL_CHAIN')
        require(len(rules)==2 and {r.get('chain') for r in rules}=={'ingress','egress'},'HOST_FENCE_KERNEL_RULES')
        for r in rules:
            require(r.get('family')=='inet' and r.get('table')==table(self.g),'HOST_FENCE_KERNEL_RULE_SCOPE')
            # nft JSON is inspected structurally rather than trusting a table name.
            expressions=r.get('expr')
            require(type(expressions) is list and len(expressions)==(2 if r['chain']=='ingress' else 3),'HOST_FENCE_KERNEL_EXPR_COUNT')
            if r['chain']=='egress':
                f=expressions[0].get('match',{})
                require(f.get('op')=='==' and f.get('right')=='local' and f.get('left',{}).get('fib',{}).get('result')=='type' and f['left']['fib'].get('flags')==['daddr'],'HOST_FENCE_KERNEL_FIB')
            m=expressions[-2].get('match',{})
            require(m.get('op')=='==' and m.get('left')=={'payload':{'protocol':'tcp','field':'dport'}},'HOST_FENCE_KERNEL_PORT_MATCH')
            right=m.get('right',{})
            require(type(right) is dict and set(right)=={'set'} and sorted(right['set'])==list(PORTS),'HOST_FENCE_KERNEL_PORT_SET')
            reject=expressions[-1].get('reject')
            require(type(reject) is dict and reject.get('type')=='tcp reset','HOST_FENCE_KERNEL_VERDICT')
        return digest(canonical(v))
    def close(self):
        self.guard()
        other=[x for x in self.inventory() if x.get('name','').startswith('cmcp_maintenance_')]
        require(not other or (len(other)==1 and other[0].get('name')==table(self.g) and other[0].get('family')=='inet'),'HOST_FENCE_FOREIGN_GENERATION')
        if not other:
            self.run(['--check','-f','-'],self.raw)
            self.guard()
            self.run(['-f','-'],self.raw)
        return self.snapshot()
    def verify(self,pin):
        require(type(pin) is str and re.fullmatch('[a-f0-9]{64}',pin) and self.snapshot()==pin,'HOST_FENCE_KERNEL_DRIFT')
        return True
    def release(self,pin,release_authority):
        self.guard()
        require(release_authority(self.b,self.g) is True,'HOST_FENCE_RELEASE_DENIED')
        self.verify(pin)
        self.guard()
        self.run(['delete','table','inet',table(self.g)])
        require(not any(x.get('name')==table(self.g) for x in self.inventory()),'HOST_FENCE_RELEASE_POSTCONDITION')
        return True
