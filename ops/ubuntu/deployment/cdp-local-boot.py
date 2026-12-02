#!/usr/bin/python3
"""Pinned boot-only CDP policy restoration and current-boot user service witness."""
import argparse
import fcntl
import hashlib
import json
import os
from pathlib import Path
import pwd
import stat
import subprocess
import time

BASE = Path("/opt/console-mcp-deploy")
RUNTIME = Path("/run/console-mcp-cdp-policy")
TABLE = "cmcp_cdp_local_v1"
POLICY_PIN = "adb9872b600c1b3f21f38f212acf4fe9a26e81465851348e1e05bf23a40bf96d"
KERNEL_PIN = "ed985264ce6e3fc900bd2b9ea7eaa1c141e42849a0fc959d754d5312cfb44ad4"
IDS = {"alex": 1000, "console-mcp": 993, "console-mcp-visible": 992,
       "console-mcp-grants": 991, "nobody": 65534}
PORTS = (9223, 9224, 9230)
NFT = "/usr/sbin/nft"
ENV = {"PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "LC_ALL": "C", "HOME": "/nonexistent"}
POLICY = b"""table inet cmcp_cdp_local_v1 {
 chain ingress {
  type filter hook input priority -140; policy accept;
  iifname != "lo" tcp dport { 9223, 9224, 9230 } reject with tcp reset
 }
 chain egress {
  type filter hook output priority -140; policy accept;
  fib daddr type local tcp dport 9223 meta skuid { 0, 993, 1000 } return
  fib daddr type local tcp dport 9224 meta skuid { 0, 992, 993, 1000 } return
  fib daddr type local tcp dport 9230 meta skuid { 0, 991, 993, 1000 } return
  fib daddr type local tcp dport { 9223, 9224, 9230 } reject with tcp reset
 }
}
"""


def need(ok, reason):
    if not ok:
        raise RuntimeError(reason)


def pin(raw):
    return hashlib.sha256(raw).hexdigest()


def boot_id():
    return Path("/proc/sys/kernel/random/boot_id").read_text().strip()


def protected(path, directory=False):
    for q in (*reversed(path.parents), path):
        s = q.lstat()
        need(s.st_uid == 0 and not s.st_mode & 0o022 and not stat.S_ISLNK(s.st_mode),
             "CDP_BOOT_CUSTODY")
        if q != path or directory:
            need(stat.S_ISDIR(s.st_mode), "CDP_BOOT_DIRECTORY")
        else:
            need(stat.S_ISREG(s.st_mode) and s.st_nlink == 1, "CDP_BOOT_FILE")
    return path


def run(args, data=None):
    p = subprocess.run(args, input=data, capture_output=True, timeout=15, env=ENV)
    need(p.returncode == 0, "CDP_BOOT_COMMAND:" + args[0] + ":" + str(p.returncode))
    need(len(p.stdout) <= 2*1024*1024, "CDP_BOOT_OUTPUT_LIMIT")
    return p.stdout


def canonical(v):
    if isinstance(v, list):
        return [canonical(x) for x in v if not (isinstance(x, dict) and "metainfo" in x)]
    if isinstance(v, dict):
        return {k: canonical(x) for k, x in v.items() if k != "handle"}
    return v


def current():
    tables = json.loads(run([NFT, "-j", "list", "tables"]))["nftables"]
    if not any(x.get("table", {}).get("family") == "inet" and
               x["table"].get("name") == TABLE for x in tables):
        return None
    raw = run([NFT, "-j", "-nn", "list", "table", "inet", TABLE])
    return pin(json.dumps(canonical(json.loads(raw)), sort_keys=True,
                          separators=(",", ":")).encode())


def namespace_identity(path):
    s = os.stat(path)
    return s.st_dev, s.st_ino


def prepare_namespace():
    """Host mount namespace only; fixed root-owned path, no firewall access."""
    need(os.geteuid() == 0, "CDP_NAMESPACE_ROOT_REQUIRED")
    need(namespace_identity("/proc/self/ns/mnt") == namespace_identity("/proc/1/ns/mnt"),
         "CDP_NAMESPACE_HOST_MOUNT_REQUIRED")
    need(namespace_identity("/proc/self/ns/net") == namespace_identity("/proc/1/ns/net"),
         "CDP_NAMESPACE_HOST_NET_REQUIRED")
    protected(RUNTIME.parent, True)
    if not os.path.lexists(RUNTIME):
        RUNTIME.mkdir(mode=0o755)
        RUNTIME.chmod(0o755)
    protected(RUNTIME, True)
    need(stat.S_IMODE(RUNTIME.stat().st_mode) == 0o755, "CDP_NAMESPACE_DIRECTORY_MODE")
    target = RUNTIME/"host-netns"
    need(not target.is_symlink(), "CDP_NAMESPACE_TARGET_SYMLINK")
    if not os.path.ismount(target):
        if not os.path.lexists(target):
            fd = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
            os.close(fd)
        protected(target)
        s = target.stat()
        need(s.st_size == 0 and stat.S_IMODE(s.st_mode) == 0o600,
             "CDP_NAMESPACE_TARGET_CUSTODY")
        run(["/usr/bin/mount", "--bind", "/proc/1/ns/net", str(target)])
    need(os.path.ismount(target), "CDP_NAMESPACE_MOUNT_ABSENT")
    need(namespace_identity(target) == namespace_identity("/proc/1/ns/net"),
         "CDP_NAMESPACE_FOREIGN_MOUNT")
    print("M8_CDP_HOST_NAMESPACE_READY")


def authority(bound=False):
    need(os.geteuid() == 0, "CDP_BOOT_ROOT_REQUIRED")
    # The dedicated root preparer pins PID 1's namespace in the host mount
    # namespace. The limited service compares nsfs identity, not an
    # environment variable or a numeric inode from a previous boot.
    host = RUNTIME/"host-netns" if bound else Path("/proc/1/ns/net")
    if bound:
        protected(RUNTIME, True)
        need(os.path.ismount(host), "CDP_BOOT_HOST_NAMESPACE_BIND_REQUIRED")
    need(namespace_identity("/proc/self/ns/net") == namespace_identity(host),
         "CDP_BOOT_HOST_NAMESPACE")
    need({name: pwd.getpwnam(name).pw_uid for name in IDS} == IDS, "CDP_BOOT_UID_DRIFT")
    need(pin(POLICY) == POLICY_PIN, "CDP_BOOT_POLICY_PIN")


def ensure(allow_create, bound=False):
    authority(bound)
    observed = current()
    if observed is None:
        need(allow_create, "CDP_BOOT_TABLE_ABSENT")
        # Restore only before any scoped host listener exists. A missing live
        # fence with active browsers is an incident, not an automatic repair.
        for port in PORTS:
            need(not run(["/usr/bin/ss", "-H", "-ltn", "sport = :" + str(port)]).strip(),
                 "CDP_BOOT_ACTIVE_LISTENER_REVIEW")
        batch = ("create table inet " + TABLE + "\n").encode() + POLICY
        run([NFT, "--check", "-f", "-"], batch)
        need(current() is None, "CDP_BOOT_TABLE_RACE")
        run([NFT, "-f", "-"], batch)
        observed = current()
    need(observed == KERNEL_PIN, "CDP_BOOT_KERNEL_DRIFT")
    return observed


def expected_witness():
    return {"schemaVersion": 1, "bootId": boot_id(), "policySha256": POLICY_PIN,
            "kernelSha256": KERNEL_PIN}


def revoke_witness():
    protected(RUNTIME, True)
    target = RUNTIME/"witness.json"
    if os.path.lexists(target):
        protected(target)
        target.unlink()


def publish():
    protected(RUNTIME, True)
    target = RUNTIME/"witness.json"
    temp = RUNTIME/"witness.tmp"
    with os.fdopen(os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o644), "w") as f:
        json.dump(expected_witness(), f, sort_keys=True)
        f.write("\n")
        f.flush()
        os.fsync(f.fileno())
    temp.chmod(0o644)
    os.replace(temp, target)
    fd = os.open(RUNTIME, os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def witness():
    # An unprivileged user manager cannot inspect nftables. This is only a
    # current-boot root receipt, not proof against later firewall changes.
    target = protected(RUNTIME/"witness.json")
    with os.fdopen(os.open(target, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as f:
        s = os.fstat(f.fileno())
        raw = f.read(4097)
        need(s.st_uid == 0 and not s.st_mode & 0o022 and stat.S_ISREG(s.st_mode)
             and s.st_nlink == 1 and len(raw) == s.st_size <= 4096, "CDP_BOOT_WITNESS_CUSTODY")
    need(json.loads(raw) == expected_witness(), "CDP_BOOT_WITNESS_DRIFT")


def locked(action):
    bound = action.endswith("-bound")
    authority(bound)
    locks = []
    try:
        for name in ("broker.lock", "lock"):
            path = protected(BASE/name)
            fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
            locks.append(fd)
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            s, t = os.fstat(fd), path.lstat()
            need((s.st_dev, s.st_ino) == (t.st_dev, t.st_ino), "CDP_BOOT_LOCK_DRIFT")
        if action in ("ensure", "ensure-bound"):
            revoke_witness()
            ensure(True, bound)
            publish()
            print("M8_CDP_BOOT_POLICY_READY")
        else:
            ensure(False, bound)
            print("M8_CDP_BOOT_KERNEL_VERIFIED")
    finally:
        for fd in reversed(locks):
            os.close(fd)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("action", choices=("prepare-namespace", "ensure-bound", "verify-bound", "verify", "witness"))
    a = p.parse_args()
    if a.action == "prepare-namespace":
        prepare_namespace()
    elif a.action == "witness":
        need(os.getuid() == IDS["alex"] and os.geteuid() == IDS["alex"], "CDP_BOOT_OWNER_UID")
        deadline = time.monotonic() + 20
        while True:
            try:
                witness()
                break
            except FileNotFoundError:
                if time.monotonic() >= deadline:
                    raise
                time.sleep(0.25)
        print("M8_CDP_CURRENT_BOOT_WITNESS_PASS")
    else:
        locked(a.action)


if __name__ == "__main__":
    main()
