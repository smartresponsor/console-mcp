#!/usr/bin/python3
"""Fixed-scope CDP access policy. Plan only on host; mutation only in an isolated lab."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import pwd
import socket
import subprocess
import sys

PORTS = (9223, 9224, 9230)
TABLE = "cmcp_cdp_local_v1"
NFT = "/usr/sbin/nft"
IP = "/usr/sbin/ip"
USERS = ("alex", "console-mcp", "console-mcp-visible", "console-mcp-grants", "nobody")
ACCESS = {
    9223: ("alex", "console-mcp"),
    9224: ("alex", "console-mcp", "console-mcp-visible"),
    9230: ("alex", "console-mcp", "console-mcp-grants"),
}
ENV = {"PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "LC_ALL": "C", "HOME": "/nonexistent"}


def require(value, reason):
    if not value:
        raise RuntimeError(reason)


def identities():
    return {name: pwd.getpwnam(name).pw_uid for name in USERS}


def validate_ids(ids):
    require(type(ids) is dict and set(ids) == set(USERS), "CDP_UID_SCOPE")
    require(all(type(v) is int and 0 < v < 2**32-1 for v in ids.values()), "CDP_UID_VALUE")
    require(len(set(ids.values())) == len(USERS), "CDP_UID_ALIAS")
    require(ids["alex"] == 1000, "CDP_OWNER_UID_DRIFT")


def allowed(ids, port):
    validate_ids(ids)
    require(type(port) is int and port in PORTS, "CDP_PORT_SCOPE")
    return tuple(sorted((0, *(ids[name] for name in ACCESS[port]))))


def render(ids):
    validate_ids(ids)
    ports = ", ".join(map(str, PORTS))
    lines = [
        "table inet " + TABLE + " {",
        " chain ingress {",
        "  type filter hook input priority -140; policy accept;",
        '  iifname != "lo" tcp dport { ' + ports + " } reject with tcp reset",
        " }",
        " chain egress {",
        "  type filter hook output priority -140; policy accept;",
    ]
    # Positive UID allow rules followed by a deny rule: packets without
    # an identifiable socket owner cannot match an allow rule.
    # fib local limits the policy to local destinations, not remote servers.
    for port in PORTS:
        uids = ", ".join(map(str, allowed(ids, port)))
        lines.append("  fib daddr type local tcp dport " + str(port)
                     + " meta skuid { " + uids + " } return")
    lines += ["  fib daddr type local tcp dport { " + ports + " } reject with tcp reset",
              " }", "}"]
    return ("\n".join(lines) + "\n").encode()


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def command(args, data=None):
    r = subprocess.run(args, input=data, capture_output=True, timeout=15, env=ENV)
    require(r.returncode == 0, "CDP_COMMAND_FAILED:" + args[0] + ":" + str(r.returncode)
            + ":" + r.stderr.decode(errors="replace")[-512:])
    require(len(r.stdout) <= 1024*1024, "CDP_OUTPUT_LIMIT")
    return r.stdout


def ns_identity():
    return (os.readlink("/proc/self/ns/net"), os.readlink("/proc/1/ns/net"))


def table_present():
    tables = json.loads(command([NFT, "-j", "list", "tables"]))
    return any(x.get("table", {}).get("family") == "inet"
               and x["table"].get("name") == TABLE for x in tables["nftables"])


def host_plan():
    require(os.geteuid() == 0, "CDP_ROOT_REQUIRED")
    require(ns_identity()[0] == ns_identity()[1], "CDP_HOST_NAMESPACE_REQUIRED")
    require(not table_present(), "CDP_EXISTING_TABLE_REVIEW_REQUIRED")
    ids = identities()
    policy = render(ids)
    command([NFT, "--check", "-f", "-"], policy)
    listeners = {}
    for port in PORTS:
        raw = command(["/usr/bin/ss", "-H", "-ltnp", "sport = :" + str(port)])
        rows = raw.decode().splitlines()
        require(len(rows) == 1 and rows[0].split()[3] == "127.0.0.1:" + str(port),
                "CDP_LISTENER_SCOPE:" + str(port))
        listeners[str(port)] = rows
    # Only return connection metadata, never query CDP or enumerate tabs.
    connections = command(["/usr/bin/ss", "-H", "-tnpe"]).decode().splitlines()
    connections = [r for r in connections if any(
        field.rsplit(":", 1)[-1] in tuple(map(str, PORTS))
        for field in r.split()[3:5])]
    require(len(connections) <= 256, "CDP_CONNECTION_INVENTORY_LIMIT")
    return {"status": "M8_CDP_HOST_PLAN_CHECKED", "mutationPerformed": False,
            "uids": ids, "policySha256": digest(policy), "policy": policy.decode(),
            "listeners": listeners, "connections": connections,
            "bootId": Path("/proc/sys/kernel/random/boot_id").read_text().strip(),
            "hostNetNamespace": ns_identity()[0]}


def probe(uid, address, port):
    # Drop all groups and all real/effective/saved UID/GID before connect.
    # Child only attempts a TCP handshake against lab-owned dummy sockets.
    pid = os.fork()
    if pid == 0:
        try:
            os.setgroups([])
            os.setresgid(uid, uid, uid)
            os.setresuid(uid, uid, uid)
            require(os.getuid() == os.geteuid() == uid, "CDP_LAB_UID")
            with socket.create_connection((address, port), timeout=2):
                os._exit(0)
        except (ConnectionRefusedError, ConnectionResetError, TimeoutError):
            os._exit(1)
        except BaseException:
            os._exit(2)
    _, status = os.waitpid(pid, 0)
    require(os.WIFEXITED(status) and os.WEXITSTATUS(status) in (0, 1), "CDP_LAB_PROBE_ERROR")
    return os.WEXITSTATUS(status) == 0


def isolated_lab():
    require(os.geteuid() == 0, "CDP_ROOT_REQUIRED")
    # Require a new network namespace while retaining host /proc.
    require(ns_identity()[0] != ns_identity()[1], "CDP_LAB_ISOLATED_NET_REQUIRED")
    require(not table_present(), "CDP_LAB_EXISTING_TABLE")
    ids = identities()
    policy = render(ids)
    command([IP, "link", "set", "lo", "up"])
    listeners = []
    addresses = ("127.0.0.1", "::1")
    try:
        for address in addresses:
            for port in PORTS:
                s = socket.socket(socket.AF_INET6 if ":" in address else socket.AF_INET)
                if ":" in address:
                    s.setsockopt(socket.IPPROTO_IPV6, socket.IPV6_V6ONLY, 1)
                s.bind((address, port))
                s.listen(128)
                listeners.append(s)
        matrix = [(name, uid, address, port)
                  for name, uid in (("root", 0), *ids.items())
                  for address in addresses for port in PORTS]
        for name, uid, address, port in matrix:
            require(probe(uid, address, port), "CDP_LAB_BASELINE:" + name + ":" + str(port))
        command([NFT, "--check", "-f", "-"], policy)
        command([NFT, "-f", "-"], policy)
        require(table_present(), "CDP_LAB_TABLE_ABSENT")
        results = []
        for name, uid, address, port in matrix:
            actual = probe(uid, address, port)
            expect = uid in allowed(ids, port)
            require(actual == expect, "CDP_LAB_MATRIX:" + name + ":" + address + ":" + str(port))
            results.append({"identity": name, "address": address, "port": port, "reachable": actual})
        # Reversal removes only the exact dedicated table in this lab namespace.
        command([NFT, "delete", "table", "inet", TABLE])
        require(not table_present(), "CDP_LAB_ROLLBACK_TABLE")
        for name, uid, address, port in matrix:
            require(probe(uid, address, port), "CDP_LAB_ROLLBACK:" + name + ":" + str(port))
        return {"status": "M8_CDP_NATIVE_NAMESPACE_LAB_PASS",
                "policySha256": digest(policy), "uids": ids,
                "matrix": results, "baselineProbes": len(matrix),
                "rollbackProbes": len(matrix), "productionChanged": False}
    finally:
        for s in listeners:
            s.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("plan", "lab"))
    args = parser.parse_args()
    print(json.dumps(host_plan() if args.action == "plan" else isolated_lab(), sort_keys=True))


if __name__ == "__main__":
    main()
