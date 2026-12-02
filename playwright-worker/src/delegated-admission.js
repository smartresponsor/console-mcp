// The Console-owned kernel lock is the only delegated operation authority.
// CDP /json/version is an identity locator, not visibility or mutation proof.
export async function acquireDelegatedAdmission({ port, rootIdentity, readVersion, inspectRoot, acquire, expectedInstance }) {
  const deny = reason => ({ ok: false, reason });
  if (port !== 9223 || typeof rootIdentity !== 'string' || inspectRoot()?.identity !== rootIdentity)
    return deny('WEB_SHARED_LEASE_ROOT_MISMATCH');
  const endpoint = 'http://127.0.0.1:9223';
  const discover = async () => {
    const version = await readVersion(port, '/json/version');
    const socket = new URL(version?.webSocketDebuggerUrl);
    if (socket.protocol !== 'ws:' || !['127.0.0.1','localhost','[::1]'].includes(socket.hostname)
        || Number(socket.port) !== port || socket.username || socket.password || socket.search || socket.hash
        || !/^\/devtools\/browser\/[a-zA-Z0-9-]{1,128}$/.test(socket.pathname))
      throw Error('CDP_IDENTITY_INVALID');
    return socket.pathname;
  };
  let browserInstance;
  try { browserInstance = await discover(); }
  catch { return deny('WEB_CDP_SESSION_UNAVAILABLE'); }
  if (expectedInstance !== undefined && expectedInstance !== browserInstance) return deny('WEB_BROWSER_TARGET_STALE');
  const lease = await acquire(JSON.stringify([endpoint,browserInstance]), 'browser', null);
  if (!lease.ok) return deny(lease.reason);
  let admitted = false;
  try {
    if (!lease.isHeld() || inspectRoot()?.identity !== rootIdentity)
      return deny('WEB_SHARED_LEASE_ADMISSION_LOST');
    try {
      if (await discover() !== browserInstance) return deny('WEB_BROWSER_TARGET_STALE');
    } catch { return deny('WEB_CDP_SESSION_UNAVAILABLE'); }
    if (!lease.isHeld() || inspectRoot()?.identity !== rootIdentity)
      return deny('WEB_SHARED_LEASE_ADMISSION_LOST');
    admitted = true;
    return { ok: true, endpoint, browserInstance, lease };
  } finally {
    if (!admitted) await lease.release();
  }
}
