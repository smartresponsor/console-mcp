#!/usr/bin/python3
"""Bounded IPC; authenticate the user-side server before sending a request."""
import json
import socket
import struct
import sys
import time
from site_config import desktop_owner_uid


class Denied(Exception):
    pass


def exchange(body, budget):
    deadline = time.monotonic() + budget / 1000
    if body['version'] == 2:
        body['deadlineNs'] = int(deadline * 1e9)

    def remaining():
        value = deadline - time.monotonic()
        if value <= 0:
            raise TimeoutError()
        return value

    with socket.socket(socket.AF_UNIX) as client:
        client.settimeout(remaining())
        client.connect('/run/console-mcp-desktop/agent.sock')
        _, uid, _ = struct.unpack('3i', client.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
        if uid != desktop_owner_uid():
            raise Denied('DESKTOP_AGENT_PEER_MISMATCH')
        client.settimeout(remaining())
        client.sendall(json.dumps(body, separators=(',', ':')).encode() + b'\n')
        data = b''
        while b'\n' not in data:
            client.settimeout(remaining())
            chunk = client.recv(4096)
            if not chunk or len(data) + len(chunk) > 65536:
                raise Denied('DESKTOP_AGENT_INVALID_REPLY')
            data += chunk
        try:
            reply = json.loads(data)
        except (ValueError, UnicodeError):
            raise Denied('DESKTOP_AGENT_INVALID_REPLY') from None
        if not isinstance(reply, dict):
            raise Denied('DESKTOP_AGENT_INVALID_REPLY')
        if reply.get('requestId') != body['requestId']:
            raise Denied('DESKTOP_AGENT_CORRELATION_MISMATCH')
        return reply


def main():
    request = sys.stdin.buffer.read(4097)
    if len(request) > 4096:
        raise SystemExit('Request too large')
    body = json.loads(request)
    if not isinstance(body, dict) or type(body.get('version')) is not int or body['version'] not in (1, 2):
        raise SystemExit('Invalid protocol')
    budget = body.pop('budgetMs', 15000 if body['version'] == 1 else None)
    if type(budget) is not int or not 100 <= budget <= (10000 if body['version'] == 2 else 15000):
        raise SystemExit('Invalid budget')
    try:
        reply = exchange(body, budget)
    except (Denied, FileNotFoundError, PermissionError, ConnectionRefusedError, TimeoutError, OSError) as error:
        reason = str(error) if isinstance(error, Denied) else {
            FileNotFoundError: 'DESKTOP_AGENT_SOCKET_MISSING',
            PermissionError: 'DESKTOP_AGENT_SOCKET_PERMISSION_DENIED',
            ConnectionRefusedError: 'DESKTOP_AGENT_CONNECTION_REFUSED',
            TimeoutError: 'DESKTOP_AGENT_IPC_TIMEOUT',
        }.get(type(error), 'DESKTOP_AGENT_IPC_FAILED')
        if body['version'] == 2:
            raise SystemExit(reason) from None
        reply = dict(ok=False, status=reason, requestId=body['requestId'])
    print(json.dumps(reply))


if __name__ == '__main__':
    main()
