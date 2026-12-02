#!/usr/bin/python3
"""Explicit, pinned live CDP transport transition. No service restart or persistence."""
import argparse
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess

BASE = Path("/opt/console-mcp-deploy")
TABLE = "cmcp_cdp_local_v1"
PORTS = (9223, 9224, 9230)
POLICY_PIN = "adb9872b600c1b3f21f38f212acf4fe9a26e81465851348e1e05bf23a40bf96d"
PLANNER_PIN = "545bbcbc7f690a23cccf7c7747bf999a6a3ede64df9b68b735687c32aaffa87f"
IDS = {"alex": 1000, "console-mcp": 993, "console-mcp-visible": 992,
       "console-mcp-grants": 991, "nobody": 65534}
ALLOWED = {9223: (0, 993, 1000), 9224: (0, 992, 993, 1000), 9230: (0, 991, 993, 1000)}
ENV = {"PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "LC_ALL": "C", "HOME": "/nonexistent"}
NFT = "/usr/sbin/nft"
LIST = [NFT, "-j", "-nn", "list", "table", "inet", TABLE]


def need(ok, reason):
    if not ok:
        raise RuntimeError(reason)


def pin(data):
    return hashlib.sha256(data).hexdigest()


def run(args, data=None):
    r = subprocess.run(args, input=data, capture_output=True, timeout=25, env=ENV)
    need(r.returncode == 0, "CDP_TRANSITION_COMMAND:" + args[0] + ":" + str(r.returncode))
    need(len(r.stdout) <= 2*1024*1024, "CDP_TRANSITION_OUTPUT_LIMIT")
    return r.stdout


def protected(path, directory=False):
    for q in (*reversed(path.parents), path):
        s = q.lstat()
        need(s.st_uid == 0 and not s.st_mode & 0o022 and not stat.S_ISLNK(s.st_mode),
             "CDP_TRANSITION_CUSTODY")
        if q != path or directory:
            need(stat.S_ISDIR(s.st_mode), "CDP_TRANSITION_DIRECTORY")
        else:
            need(stat.S_ISREG(s.st_mode) and s.st_nlink == 1, "CDP_TRANSITION_FILE")
    return path


def canonical(value):
    if isinstance(value, list):
        return [canonical(x) for x in value if not (isinstance(x, dict) and "metainfo" in x)]
    if isinstance(value, dict):
        return {k: canonical(v) for k, v in value.items() if k != "handle"}
    return value


def kernel_digest(raw):
    return pin(json.dumps(canonical(json.loads(raw)), sort_keys=True,
                          separators=(",", ":")).encode())


def table_exists():
    return any(x.get("table", {}).get("family") == "inet" and
               x["table"].get("name") == TABLE
               for x in json.loads(run([NFT, "-j", "list", "tables"]))["nftables"])


def expected_kernel(policy):
    # Compute the exact kernel representation in a disposable namespace.
    code = """import os,sys,subprocess
assert os.readlink('/proc/self/ns/net') != os.readlink('/proc/1/ns/net')
p=sys.stdin.buffer.read()
subprocess.run(['/usr/sbin/nft','-f','-'],input=p,check=True)
subprocess.run(['/usr/sbin/nft','-j','-nn','list','table','inet','cmcp_cdp_local_v1'],check=True)
"""
    return kernel_digest(run(["/usr/bin/unshare", "--net", "--", "/usr/bin/python3",
                              "-I", "-B", "-c", code], policy))


def connections(rows):
    result = []
    for row in rows:
        fields = row.split()
        need(len(fields) >= 5 and fields[0] == "ESTAB", "CDP_CONNECTION_STATE")
        local, remote = fields[3:5]
        # Only outgoing client sides require authorization. Preserve both
        # sides of existing connections via socket inode, not timer text.
        port = int(remote.rsplit(":", 1)[-1])
        if port in PORTS:
            uids = re.findall(r"(?:^|\s)uid:(\d+)(?=\s|$)", row)
            need(len(uids) == 1 and int(uids[0]) in ALLOWED[port], "CDP_CONNECTION_UID")
        inode = re.findall(r"(?:^|\s)ino:(\d+)(?=\s|$)", row)
        need(len(inode) == 1 and int(inode[0]) > 0, "CDP_CONNECTION_INODE")
        result.append((local, remote, inode[0]))
    return sorted(result)


def live_connections():
    # Unfiltered inventory preserves the State column.
    rows = run(["/usr/bin/ss", "-H", "-tnpe"]).decode().splitlines()
    scoped = [r for r in rows if r.split()[0] == "ESTAB" and any(
        f.rsplit(":", 1)[-1] in tuple(map(str, PORTS)) for f in r.split()[3:5])]
    return connections(scoped)


def processes():
    result = {}
    for port in PORTS:
        rows = run(["/usr/bin/ss", "-H", "-ltnp", "sport = :" + str(port)]).decode().splitlines()
        need(len(rows) == 1 and rows[0].split()[3] == "127.0.0.1:" + str(port),
             "CDP_LISTENER_SCOPE")
        pids = re.findall(r'\("msedge",pid=(\d+),fd=\d+\)', rows[0])
        need(len(pids) == 1, "CDP_LISTENER_PROCESS")
        pid = int(pids[0])
        start = Path("/proc", str(pid), "stat").read_text().rsplit(")", 1)[1].split()[19]
        result[str(port)] = [pid, start]
    return result


def production():
    fields = run(["/usr/bin/systemctl", "show", "console-mcp.service",
                  "-p", "MainPID", "-p", "ActiveState"]).decode().splitlines()
    result = dict(x.split("=", 1) for x in fields)
    need(result.get("ActiveState") == "active" and int(result.get("MainPID", "0")) > 1,
         "CDP_CONSOLE_INACTIVE")
    pid = int(result["MainPID"])
    return {"service": result,
            "startTicks": Path("/proc", str(pid), "stat").read_text().rsplit(")", 1)[1].split()[19],
            "registry": pin(protected(BASE/"registry.json").read_bytes()),
            "brokerPolicy": pin(protected(BASE/"broker-policy.json").read_bytes()),
            "bootId": Path("/proc/sys/kernel/random/boot_id").read_text().strip()}


def health():
    # No target enumeration or CDP command; retain only a hash of the browser
    # instance ID. Positive requests run under the exact intended UID.
    code = """import http.client,json,sys,hashlib
from urllib.parse import urlsplit
port=int(sys.argv[1])
c=http.client.HTTPConnection('127.0.0.1',port,timeout=3)
c.request('GET','/json/version')
r=c.getresponse()
assert r.status==200
b=r.read(65537)
assert len(b)<=65536
u=urlsplit(json.loads(b)['webSocketDebuggerUrl'])
assert u.scheme=='ws' and u.hostname=='127.0.0.1' and u.port==port and not (u.username or u.password or u.query or u.fragment)
assert u.path.startswith('/devtools/browser/')
print(hashlib.sha256(u.path.encode()).hexdigest())
"""
    result = {}
    for port, uids in ALLOWED.items():
        for uid in uids:
            raw = run(["/usr/bin/setpriv", "--reuid="+str(uid), "--regid="+str(uid),
                       "--clear-groups", "/usr/bin/python3", "-I", "-B", "-c", code, str(port)])
            value = raw.decode().strip()
            need(re.fullmatch("[a-f0-9]{64}", value), "CDP_HEALTH_FORMAT")
            result[str(port)+":"+str(uid)] = value
    return result


def negatives():
    code = """import socket,sys
try:
    with socket.create_connection(('127.0.0.1',int(sys.argv[1])),timeout=2):
        sys.exit(1)
except (ConnectionRefusedError,ConnectionResetError):
    sys.exit(0)
"""
    count = 0
    for port in PORTS:
        for uid in IDS.values():
            if uid not in ALLOWED[port]:
                run(["/usr/bin/setpriv", "--reuid="+str(uid), "--regid="+str(uid),
                     "--clear-groups", "/usr/bin/python3", "-I", "-B", "-c", code, str(port)])
                count += 1
    return count


def write_receipt(path, value):
    temp = path.with_suffix(".tmp")
    with os.fdopen(os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600), "w") as f:
        json.dump(value, f, sort_keys=True)
        f.write("\n")
        f.flush()
        os.fsync(f.fileno())
    os.replace(temp, path)
    fd = os.open(path.parent, os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def transition(directory, approved):
    need(approved == POLICY_PIN, "CDP_EXACT_POLICY_APPROVAL")
    need(os.readlink("/proc/self/ns/net") == os.readlink("/proc/1/ns/net"), "CDP_HOST_NAMESPACE")
    need(not table_exists(), "CDP_EXISTING_TABLE_REVIEW")
    planner = protected(directory/"cdp-local-policy.py")
    need(pin(planner.read_bytes()) == PLANNER_PIN, "CDP_PLANNER_PIN")
    plan = json.loads(run(["/usr/bin/python3", "-I", "-B", str(planner), "plan"]))
    policy = plan["policy"].encode()
    need(plan["uids"] == IDS and plan["policySha256"] == approved and pin(policy) == approved,
         "CDP_POLICY_DRIFT")
    # Exclusive create, not additive update of an existing table.
    batch = ("create table inet " + TABLE + "\n").encode() + policy
    expected = expected_kernel(batch)
    before = {"production": production(), "browsers": processes(),
              "health": health(), "connections": live_connections()}
    intent = directory/"transition.json"
    need(not os.path.lexists(intent), "CDP_TRANSITION_INTENT_EXISTS")
    record = {"phase": "prepared", "policySha256": approved,
              "kernelSha256": expected, "before": before}
    write_receipt(intent, record)
    need(not table_exists() and production() == before["production"] and
         processes() == before["browsers"] and live_connections() == before["connections"],
         "CDP_BASELINE_DRIFT")
    run([NFT, "--check", "-f", "-"], batch)
    created = False
    try:
        run([NFT, "-f", "-"], batch)
        created = True
        need(kernel_digest(run(LIST)) == expected, "CDP_KERNEL_DRIFT")
        after_health = health()
        denied = negatives()
        need(after_health == before["health"], "CDP_BROWSER_IDENTITY_DRIFT")
        need(production() == before["production"] and processes() == before["browsers"],
             "CDP_RUNTIME_DRIFT")
        need(set(tuple(x) for x in before["connections"]) <= set(live_connections()),
             "CDP_EXISTING_CONNECTION_LOST")
        need(kernel_digest(run(LIST)) == expected, "CDP_KERNEL_DRIFT")
        record.update(phase="accepted", deniedProbes=denied,
                      positiveProbes=len(after_health), productionReleaseChanged=False,
                      persistenceConfigured=False)
        write_receipt(intent, record)
    except BaseException:
        # Only delete a table whose exact normalized kernel content matches
        # the intended generation. Foreign drift requires manual review.
        if table_exists():
            need(created, "CDP_CREATE_OUTCOME_UNKNOWN_REVIEW_REQUIRED")
            need(kernel_digest(run(LIST)) == expected, "CDP_ROLLBACK_FOREIGN_TABLE")
            run([NFT, "delete", "table", "inet", TABLE])
        need(not table_exists(), "CDP_ROLLBACK_FAILED")
        record.update(phase="rolled_back")
        write_receipt(intent, record)
        raise
    return {"status": "M8_CDP_LIVE_TRANSITION_PASS", "policySha256": approved,
            "kernelSha256": expected, "positiveProbes": record["positiveProbes"],
            "deniedProbes": record["deniedProbes"], "preservedConnections": len(before["connections"]),
            "productionReleaseChanged": False, "persistenceConfigured": False}


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--apply-exact-policy", required=True)
    a = p.parse_args()
    need(os.geteuid() == 0, "CDP_ROOT_REQUIRED")
    directory = protected(Path(__file__).absolute().parent, True)
    need(directory.parent == BASE and directory.name.startswith("m8-cdp-live-"), "CDP_STAGE_SCOPE")
    locks = []
    try:
        for name in ("broker.lock", "lock"):
            path = protected(BASE/name)
            fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
            locks.append(fd)
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            s, t = os.fstat(fd), path.lstat()
            need((s.st_dev, s.st_ino) == (t.st_dev, t.st_ino), "CDP_LOCK_DRIFT")
        print(json.dumps(transition(directory, a.apply_exact_policy), sort_keys=True))
    finally:
        for fd in reversed(locks):
            os.close(fd)


if __name__ == "__main__":
    main()
