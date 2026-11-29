"""Guard for the existing paired root session. No provisioning or unit effects.

The existing administrative lock serializes cooperating prepare/validate/deploy
actors. The admission fence excludes participating shared producers only.
This is not an independent grant of activation or proof of universal exclusion.
"""
import contextlib,re,subprocess
UNITS=("console-mcp-candidate-check.service","console-mcp-rollback-check.service")
PROPERTIES=("LoadState","ActiveState","SubState","MainPID","ControlGroup","Job","InvocationID","KillMode","Restart","NeedDaemonReload")
def need(ok,msg):
    if not ok:raise RuntimeError(msg)
def observe(unit):
    need(unit in UNITS,"RELEASE_CHECK_SCOPE")
    p=subprocess.run(["/usr/bin/systemctl","show",unit,*["--property="+k for k in PROPERTIES]],capture_output=True,text=True,timeout=10)
    need(p.returncode==0 and len(p.stdout)<=8192,"RELEASE_CHECK_OBSERVATION")
    rows={}
    for line in p.stdout.splitlines():
        k,sep,v=line.partition("=")
        need(sep and k in PROPERTIES and k not in rows,"RELEASE_CHECK_PROPERTY")
        rows[k]=v
    need(set(rows)==set(PROPERTIES),"RELEASE_CHECK_PROPERTY_SET")
    return rows
def require_retired(empty,observer=observe):
    """Read-only witness. No implicit stop of unknown or active units."""
    for u in UNITS:
        x=observer(u)
        need(set(x)==set(PROPERTIES),"RELEASE_CHECK_PROPERTY_SET")
        need(x["LoadState"]=="loaded" and x["ActiveState"]=="inactive" and x["SubState"]=="dead" and x["MainPID"]=="0" and x["Job"]=="" and x["NeedDaemonReload"]=="no" and x["Restart"]=="no" and x["KillMode"]=="control-group" and x["ControlGroup"] in ("","/system.slice/"+u) and (x["InvocationID"]=="" or re.fullmatch("[a-f0-9]{32}",x["InvocationID"])),"RELEASE_CHECK_NOT_RETIRED:"+u)
        need(empty(u) is True,"RELEASE_CHECK_CGROUP_NOT_EMPTY:"+u)
        need(observer(u)==x and empty(u) is True,"RELEASE_CHECK_RETIREMENT_DRIFT:"+u)
    return True
@contextlib.contextmanager
def exclusive_session(helper,boundary,retired,*,timeout=15):
    # Production boundary is supplied solely by the verified root dispatcher.
    # Tests can use the module's private Boundary API, never the production CLI.
    with helper["Fence"](boundary,"exclusive",timeout) as fence:
        fence.assert_empty()
        need(retired() is True,"RELEASE_CHECK_RETIREMENT_UNVERIFIED")
        yield fence
        # On an exception no terminal success is inferred. The existing root
        # journal, not flock lifetime, remains recovery authority.
        fence.assert_empty()
        need(retired() is True,"RELEASE_CHECK_RETIREMENT_UNVERIFIED")
