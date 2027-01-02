#!/usr/bin/python3
"""Resolve exactly one local X11 login; fresh sd-login + logind D-Bus checks."""
import ctypes
import os
import pwd
import stat
from pathlib import Path
import re
import time
from site_config import desktop_owner_uid, desktop_site, assert_desktop_owner

SESSION_ID = re.compile(r'[A-Za-z0-9][A-Za-z0-9_-]{0,63}')
MAX_SESSIONS = 512
SERVICE = 'org.freedesktop.login1'
PROPERTIES = 'org.freedesktop.DBus.Properties'


def remaining(deadline):
    left = deadline - time.monotonic()
    if left <= 0:
        raise TimeoutError('Graphical session discovery deadline')
    return left


def validate_ids(ids):
    if (not ids or len(ids) > MAX_SESSIONS or len(set(ids)) != len(ids)
            or not all(SESSION_ID.fullmatch(sid) for sid in ids)):
        raise RuntimeError('Invalid logind user session inventory')
    return set(ids)


class NativeLogin:
    def __init__(self):
        self.lib = ctypes.CDLL('libsystemd.so.0')
        self.free = ctypes.CDLL('libc.so.6').free
        self.free.argtypes = [ctypes.c_void_p]
        self.free.restype = None
        self.lib.sd_session_get_type.argtypes = [ctypes.c_char_p, ctypes.POINTER(ctypes.c_void_p)]
        self.lib.sd_session_get_type.restype = ctypes.c_int
        self.lib.sd_session_get_class.argtypes = [ctypes.c_char_p, ctypes.POINTER(ctypes.c_void_p)]
        self.lib.sd_session_get_class.restype = ctypes.c_int
        self.lib.sd_session_get_state.argtypes = [ctypes.c_char_p, ctypes.POINTER(ctypes.c_void_p)]
        self.lib.sd_session_get_state.restype = ctypes.c_int
        self.lib.sd_session_get_uid.argtypes = [ctypes.c_char_p, ctypes.POINTER(ctypes.c_uint)]
        self.lib.sd_session_get_uid.restype = ctypes.c_int
        self.lib.sd_session_is_remote.argtypes = [ctypes.c_char_p]
        self.lib.sd_session_is_remote.restype = ctypes.c_int

    def string(self, method, sid):
        ptr = ctypes.c_void_p()
        try:
            rc = getattr(self.lib, method)(sid.encode('ascii'), ctypes.byref(ptr))
            if rc < 0 or not ptr.value:
                raise RuntimeError('Native session property unavailable: ' + method)
            return ctypes.string_at(ptr).decode('ascii')
        finally:
            if ptr.value:
                self.free(ptr)

    def classify(self, sid):
        # All IDs come from the authoritative D-Bus user inventory.
        uid = ctypes.c_uint()
        raw = sid.encode('ascii')
        if self.lib.sd_session_get_uid(raw, ctypes.byref(uid)) < 0 or uid.value != desktop_owner_uid():
            raise RuntimeError('Native session UID mismatch')
        kind = self.string('sd_session_get_type', sid)
        cls = self.string('sd_session_get_class', sid)
        remote = self.lib.sd_session_is_remote(raw)
        if remote not in (0, 1):
            raise RuntimeError('Native session remote status unavailable')
        state = self.string('sd_session_get_state', sid)
        if state not in ('opening', 'online', 'active', 'closing'):
            raise RuntimeError('Native session state unavailable')
        return kind, cls, bool(remote), state


class Logind:
    def __init__(self):
        # python3-dbus is a system dependency on the supported Ubuntu host.
        # No fallback to a weaker identity check if it is unavailable.
        try:
            import dbus
        except ImportError as error:
            raise RuntimeError('System D-Bus unavailable') from error
        self.dbus = dbus
        self.bus = dbus.SystemBus(private=True)

    def interface(self, path, name):
        return self.dbus.Interface(self.bus.get_object(SERVICE, path, introspect=False), name)

    def inventory(self, deadline):
        manager = self.interface('/org/freedesktop/login1', SERVICE+'.Manager')
        path = manager.GetUser(self.dbus.UInt32(desktop_owner_uid()), timeout=remaining(deadline))
        user = self.interface(path, PROPERTIES)
        rows = user.Get(SERVICE+'.User', 'Sessions', timeout=remaining(deadline))
        ids = [str(row[0]) for row in rows]
        validate_ids(ids)
        paths = {str(row[0]): str(row[1]) for row in rows}
        if len(set(paths.values())) != len(paths) or any(
                not p.startswith('/org/freedesktop/login1/session/') for p in paths.values()):
            raise RuntimeError('Invalid logind object identity')
        return paths

    def properties(self, sid, path, deadline):
        p = self.interface(path, PROPERTIES).GetAll(SERVICE+'.Session', timeout=remaining(deadline))
        if str(p['Id']) != sid or int(p['User'][0]) != desktop_owner_uid():
            raise RuntimeError('Logind selected identity mismatch')
        return dict(Id=sid, User=str(desktop_owner_uid()), Name=str(p['Name']), Display=str(p['Display']),
                    Type=str(p['Type']), Class=str(p['Class']),
                    Remote='yes' if p['Remote'] else 'no',
                    Active='yes' if p['Active'] else 'no',
                    LockedHint='yes' if p['LockedHint'] else 'no', State=str(p['State']), Service=str(p['Service']))

    def close(self):
        self.bus.close()


def classify_inventory(native, paths, deadline):
    validate_ids(list(paths))
    rows = {}
    for sid in sorted(paths):
        remaining(deadline)
        rows[sid] = native.classify(sid)
    return rows


def graphical(rows):
    # A logged-out session may linger in logind while an ssh-agent exits.
    # Never select it, and still deny multiple non-closing local X11 sessions.
    found = [sid for sid, props in rows.items()
             if props[:3] == ('x11', 'user', False) and props[3] != 'closing']
    if len(found) != 1:
        raise RuntimeError('Exactly one configured owner X11 login required')
    return found[0]


def check_selected(p, sid, state):
    if (p['Id'], p['User'], p['Type'], p['Class'], p['Remote']) != (sid, str(desktop_owner_uid()), 'x11', 'user', 'no'):
        raise RuntimeError('Logind selected identity mismatch')
    if p['Name']!=desktop_site()['desktop']['username']:
        raise RuntimeError('Logind selected username mismatch')
    if p['State'] != state or state == 'closing':
        raise RuntimeError('Logind selected state mismatch')
    if p['Active'] not in ('yes','no') or p['LockedHint'] not in ('yes','no'):
        raise RuntimeError('Logind active/locked state unavailable')


def expected_xauthority(service):
    uid = desktop_owner_uid()
    if service in ('gdm-password', 'gdm-autologin', 'gdm'):
        return f'/run/user/{uid}/gdm/Xauthority'
    if service in ('lightdm', 'lightdm-autologin'):
        owner = pwd.getpwuid(uid)
        if owner.pw_name != desktop_site()['desktop']['username']:
            raise RuntimeError('Desktop account mismatch')
        return str(Path(owner.pw_dir) / '.Xauthority')
    raise RuntimeError('Unsupported X11 login service')


def normalize_x11_display(value):
    # Xlib accepts :N and :N.0 for the same local default screen. Do not
    # conflate other screens, TCP/remote displays, or malformed identities.
    match = re.fullmatch(r':(0|[1-9][0-9]{0,4})(?:\.0)?', value or '')
    return ':' + match.group(1) if match else None


def verify_environment(sid, deadline, selected):
    displays = set()
    for proc in Path('/proc').glob('[0-9]*'):
        remaining(deadline)
        try:
            if proc.stat().st_uid != os.getuid() or f'/session-{sid}.scope' not in (proc / 'cgroup').read_text():
                continue
            env = dict(v.split('=', 1) for v in (proc / 'environ').read_text().split('\0') if '=' in v)
            if env.get('DISPLAY') and env.get('XAUTHORITY') == os.environ.get('XAUTHORITY'):
                displays.add(normalize_x11_display(env['DISPLAY']))
        except (OSError, ValueError):
            pass
    display = normalize_x11_display(os.environ.get('DISPLAY'))
    authority = expected_xauthority(selected['Service'])
    if (not display or normalize_x11_display(selected['Display']) != display or displays != {display}
            or os.environ.get('XAUTHORITY') != authority
            or os.environ.get('XDG_RUNTIME_DIR') != f'/run/user/{desktop_owner_uid()}'):
        raise RuntimeError('X11 graphical environment not imported')
    path = Path(authority)
    s = path.lstat()
    if (path.resolve() != path or not stat.S_ISREG(s.st_mode)
            or s.st_uid != os.getuid() or s.st_mode & 0o077):
        raise RuntimeError('Invalid Xauthority custody')


def resolve(native, logind, deadline):
    paths = logind.inventory(deadline)
    rows = classify_inventory(native, paths, deadline)
    sid = graphical(rows)
    before = logind.properties(sid, paths[sid], deadline)
    check_selected(before, sid, rows[sid][3])
    verify_environment(sid, deadline, before)
    # The passive native files and D-Bus are not one atomic snapshot.
    # Refuse observed disagreement or changes; do not cache eligibility.
    after_paths = logind.inventory(deadline)
    if after_paths != paths or classify_inventory(native, after_paths, deadline) != rows:
        raise RuntimeError('Logind session inventory changed')
    after = logind.properties(sid, paths[sid], deadline)
    check_selected(after, sid, rows[sid][3])
    if after != before:
        raise RuntimeError('Logind graphical session changed')
    remaining(deadline)
    return after


def session(timeout=3.0):
    assert_desktop_owner()
    deadline = time.monotonic() + timeout
    logind = None
    try:
        native = NativeLogin()
        logind = Logind()
        return resolve(native, logind, deadline)
    except (OSError, ValueError, KeyError, TypeError) as error:
        raise RuntimeError('Graphical session discovery unavailable') from error
    except Exception as error:
        if logind is not None and isinstance(error, logind.dbus.DBusException):
            raise RuntimeError('Logind D-Bus unavailable') from error
        # D-Bus connection setup can fail before Logind() returns.
        if type(error).__module__.startswith('dbus'):
            raise RuntimeError('Logind D-Bus unavailable') from error
        raise
    finally:
        if logind is not None:
            logind.close()


if __name__ == '__main__':
    import json
    print(json.dumps(session(), separators=(',', ':')))
