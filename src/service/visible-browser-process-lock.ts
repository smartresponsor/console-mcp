import { AsyncLocalStorage } from "node:async_hooks";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, realpathSync } from "node:fs";
import { isAbsolute, join } from "node:path";

// Kernel-held locks are released when the helper exits, including on parent crash.
// A shared instance lock permits independent target operations; browser-wide
// operations take the exclusive instance lock. Target locks are always exclusive.
const helper = String.raw`import fcntl, os, stat, sys
instance_path, target_path, mode, root_identity = sys.argv[1:]
fds=[]
def checked_open(path):
    fd=os.open(path, os.O_CREAT|os.O_RDWR|os.O_NOFOLLOW|os.O_NONBLOCK, 0o600)
    fds.append(fd)
    st=os.fstat(fd)
    if not stat.S_ISREG(st.st_mode) or st.st_uid!=os.getuid() or st.st_nlink!=1 or st.st_mode & 0o077:
        raise ValueError("insecure lock inode")
    return fd
def checked_instance(fd):
    root=os.stat(os.path.dirname(instance_path), follow_symlinks=False)
    if not stat.S_ISDIR(root.st_mode) or root.st_uid!=os.getuid() or root.st_mode & 0o077 or "%d:%d"%(root.st_dev,root.st_ino)!=root_identity:
        raise ValueError("lease root changed")
    held=os.fstat(fd)
    current=os.stat(instance_path, follow_symlinks=False)
    if not stat.S_ISREG(held.st_mode) or held.st_uid!=os.getuid() or held.st_nlink!=1 or held.st_mode & 0o077 or (held.st_dev,held.st_ino)!=(current.st_dev,current.st_ino):
        raise ValueError("lease inode changed")
    return held
def reply(message):
    sys.stdout.write(message+"\n")
    sys.stdout.flush()
try:
    instance_fd=checked_open(instance_path)
    fcntl.flock(instance_fd, (fcntl.LOCK_EX if mode=="browser" else fcntl.LOCK_SH)|fcntl.LOCK_NB)
    instance_stat=checked_instance(instance_fd)
    if instance_stat.st_size != 0:
        sys.stdout.write("RECOVERY_REQUIRED\n")
        sys.stdout.flush()
        sys.exit(0)
    if mode=="target":
        fd=checked_open(target_path)
        fcntl.flock(fd, fcntl.LOCK_EX|fcntl.LOCK_NB)
    sys.stdout.write("ACQUIRED %d:%d\n" % (instance_stat.st_dev,instance_stat.st_ino))
    sys.stdout.flush()
    armed=False
    while True:
        command=sys.stdin.buffer.readline(16)
        if not command:
            break
        try:
            current=checked_instance(instance_fd)
            if mode!="browser":
                raise ValueError("exclusive lease required")
            if command==b"ARM\n" and not armed and current.st_size==0:
                if os.pwrite(instance_fd,b"1",0)!=1:
                    raise ValueError("short intent write")
                os.fsync(instance_fd)
                checked_instance(instance_fd)
                armed=True
                reply("ARMED")
            elif command==b"CLEAR\n" and armed and current.st_size==1:
                os.ftruncate(instance_fd,0)
                os.fsync(instance_fd)
                checked_instance(instance_fd)
                armed=False
                reply("CLEARED")
            else:
                raise ValueError("invalid barrier command")
        except Exception:
            reply("BARRIER_UNAVAILABLE")
            break
except BlockingIOError:
    sys.stdout.write("BUSY\n")
    sys.stdout.flush()
except Exception:
    sys.stdout.write("UNAVAILABLE\n")
    sys.stdout.flush()`;

export type ProcessLease = { ok: true; isHeld: () => boolean; release: () => Promise<void>;
  armRecoveryBarrier: () => Promise<void>; clearRecoveryBarrier: () => Promise<void> } |
  { ok: false; reason: "CROSS_PROCESS_LEASE_BUSY" | "CROSS_PROCESS_LEASE_UNAVAILABLE" | "CROSS_PROCESS_LEASE_RECOVERY_REQUIRED" };
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
// The peer must witness the same directory inode, not merely the same path.
export function inspectVisibleProcessLeaseRoot(): { path: string; identity: string } | null {
  const root = process.env.CONSOLE_MCP_VISIBLE_LEASE_ROOT;
  const uid = process.getuid?.();
  if (!root || uid === undefined) return null;
  try {
    if (!isAbsolute(root) || realpathSync(root) !== root) return null;
    const stat = lstatSync(root, { bigint: true });
    if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== BigInt(uid) || (stat.mode & 0o077n)) return null;
    return { path: root, identity: `${stat.dev}:${stat.ino}` };
  } catch { return null; }
}
// Called only after the protected operation finishes. A sent signal is not
// evidence of exit. Concurrent release callers share one termination promise.
export function createProcessLeaseRelease(child: ChildProcessWithoutNullStreams,
  graceMs = 1000, killMs = 1000, confirmMs = 1000): () => Promise<void> {
  let pending: Promise<void> | undefined;
  return () => pending ??= new Promise<void>((resolve, reject) => {
    if (child.exitCode !== null || child.signalCode !== null) { resolve(); return; }
    let settled = false;
    const timers: ReturnType<typeof setTimeout>[] = [];
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      for (const timer of timers) clearTimeout(timer);
      child.removeListener("exit", exited);
      error ? reject(error) : resolve();
    };
    const exited = () => finish();
    child.once("exit", exited);
    if (child.exitCode !== null || child.signalCode !== null) { finish(); return; }
    timers.push(setTimeout(() => { try { child.kill("SIGTERM"); } catch {} }, graceMs));
    timers.push(setTimeout(() => { try { child.kill("SIGKILL"); } catch {} }, graceMs + killMs));
    timers.push(setTimeout(() => {
      if (child.exitCode !== null || child.signalCode !== null) finish();
      else finish(new Error("CROSS_PROCESS_LEASE_RELEASE_UNVERIFIED"));
    }, graceMs + killMs + confirmMs));
    try { child.stdin.end(); } catch { /* escalation remains armed */ }
  });
}
export async function acquireVisibleProcessLease(instanceKey: string, level: "browser" | "target", targetId: string | null): Promise<ProcessLease> {
  if (process.platform !== "linux" || !instanceKey || (level === "target" && !/^[a-f0-9]{32}$/i.test(targetId ?? "")))
    return { ok: false, reason: "CROSS_PROCESS_LEASE_UNAVAILABLE" };
  const uid = process.getuid?.();
  if (uid === undefined) return { ok: false, reason: "CROSS_PROCESS_LEASE_UNAVAILABLE" };
  const root = inspectVisibleProcessLeaseRoot();
  if (!root) return { ok: false, reason: "CROSS_PROCESS_LEASE_UNAVAILABLE" };
  const instancePath = join(root.path, `${digest(instanceKey)}.instance.lock`);
  const targetPath = level === "target" ? join(root.path, `${digest(instanceKey + ":" + targetId)}.target.lock`) : "-";
  return await new Promise<ProcessLease>(resolve => {
    let finished = false;
    let output = "";
    const child: ChildProcessWithoutNullStreams = spawn("/usr/bin/python3", ["-u", "-c", helper, instancePath, targetPath, level, root.identity],
      { stdio: ["pipe", "pipe", "pipe"], env: { PATH: "/usr/bin:/bin" } });
    const finish = (result: ProcessLease) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      resolve(result);
    };
    const release = createProcessLeaseRelease(child);
    let terminating = false;
    const deny = (reason: Extract<ProcessLease, {ok:false}>["reason"]) => {
      if (finished || terminating) return;
      terminating = true;
      clearTimeout(timer);
      void release().then(() => finish({ ok: false, reason }),
        () => finish({ ok: false, reason: "CROSS_PROCESS_LEASE_UNAVAILABLE" }));
    };
    const timer = setTimeout(() => deny("CROSS_PROCESS_LEASE_UNAVAILABLE"), 3000);
    child.stdout.on("data", chunk => {
      if (finished || terminating) return;
      output += String(chunk);
      if (output.length > 64) { deny("CROSS_PROCESS_LEASE_UNAVAILABLE"); return; }
      const receipt = /^ACQUIRED ([0-9]+:[0-9]+)\n$/.exec(output);
      if (receipt) {
        let releasing = false, armed = false, poisoned = false;
        const barrierError = () => new Error("CROSS_PROCESS_LEASE_BARRIER_UNAVAILABLE");
        const isHeld = () => !releasing && !poisoned && child.exitCode === null && child.signalCode === null && !child.killed;
        type Pending = { expected: string; buffer: string; timer: ReturnType<typeof setTimeout>; resolve: () => void; reject: (error: Error) => void };
        let pending: Pending | undefined;
        const failCommand = () => {
          poisoned = true;
          const command = pending;
          pending = undefined;
          if (command) { clearTimeout(command.timer); command.reject(barrierError()); }
        };
        child.stdout.on("data", chunk => {
          if (!pending) return;
          pending.buffer += String(chunk);
          if (pending.buffer === pending.expected) {
            const command = pending;
            pending = undefined;
            clearTimeout(command.timer);
            command.resolve();
          } else if (pending.buffer.length > 64 || pending.buffer.includes("\n")) failCommand();
        });
        child.once("exit", failCommand);
        child.once("error", failCommand);
        // The flock holder itself writes and fsyncs the exact locked inode.
        // A lost ACK never authorizes capture, and no late reply can reopen it.
        const changeBarrier = async (arm: boolean) => {
          if (level !== "browser" || !isHeld() || pending || arm === armed ||
              inspectVisibleProcessLeaseRoot()?.identity !== root.identity)
            throw barrierError();
          await new Promise<void>((resolve, reject) => {
            pending = { expected: arm ? "ARMED\n" : "CLEARED\n", buffer: "",
              timer: setTimeout(failCommand, 3000), resolve, reject };
            try {
              child.stdin.write(arm ? "ARM\n" : "CLEAR\n", error => { if (error) failCommand(); });
            } catch { failCommand(); }
          });
          armed = arm;
          if (!isHeld() || inspectVisibleProcessLeaseRoot()?.identity !== root.identity) throw barrierError();
        };
        finish({ ok: true, isHeld, release: () => {
          releasing = true;
          if (pending) failCommand();
          return release();
        }, armRecoveryBarrier: () => changeBarrier(true), clearRecoveryBarrier: () => changeBarrier(false) });
      } else if (output === "BUSY\n") deny("CROSS_PROCESS_LEASE_BUSY");
      else if (output === "RECOVERY_REQUIRED\n") deny("CROSS_PROCESS_LEASE_RECOVERY_REQUIRED");
      else if (output === "UNAVAILABLE\n" || output.includes("\n")) deny("CROSS_PROCESS_LEASE_UNAVAILABLE");
    });
    child.stdin.on("error", () => {});
    child.stderr.resume();
    child.on("error", () => { if (!terminating) finish({ ok: false, reason: "CROSS_PROCESS_LEASE_UNAVAILABLE" }); });
    child.on("close", () => { if (!terminating) finish({ ok: false, reason: "CROSS_PROCESS_LEASE_UNAVAILABLE" }); });
  });
}

// A preflight pin conveys identity, never kernel ownership. It expires with the call.
type DelegatedPin = { browserInstance: string; targetId: string; active: boolean };
const delegatedPinScope = new AsyncLocalStorage<DelegatedPin>();
export function getDelegatedAdmissionPin(): {browserInstance:string;targetId:string} | undefined {
  const pin = delegatedPinScope.getStore();
  return pin?.active ? {browserInstance:pin.browserInstance,targetId:pin.targetId} : undefined;
}
export async function runWithDelegatedAdmissionPin<T>(browserInstance:string,targetId:string,run:()=>Promise<T>):Promise<T> {
  if (!/^\/devtools\/browser\/[a-zA-Z0-9-]{1,128}$/.test(browserInstance) || !/^[a-f0-9]{32}$/i.test(targetId))
    throw new Error("WEB_SHARED_LEASE_ADMISSION_LOST");
  const pin = {browserInstance,targetId,active:true};
  try { return await delegatedPinScope.run(pin,run); }
  finally { pin.active=false; }
}

type HeldLease = Extract<ProcessLease, { ok: true }>;
type LeaseScope = { key: string; lease: HeldLease; active: boolean };
const leaseScope = new AsyncLocalStorage<LeaseScope>();

// Reuse only an in-process, live lease object. No caller header or env flag
// can manufacture ownership, and inherited async work cannot reuse it after exit.
export async function runWithHeldVisibleProcessLease<T>(key: string, lease: HeldLease, run: () => Promise<T>): Promise<T> {
  if (!lease.isHeld()) throw new Error("CROSS_PROCESS_LEASE_UNAVAILABLE");
  const scope = { key, lease, active: true };
  try {
    const result = await leaseScope.run(scope, run);
    if (!lease.isHeld()) throw new Error("CROSS_PROCESS_LEASE_LOST");
    return result;
  } finally { scope.active = false; }
}

export async function withVisibleProcessLease<T>(key: string, run: () => Promise<T>): Promise<T> {
  const current = leaseScope.getStore();
  if (current) {
    if (!current.active || current.key !== key || !current.lease.isHeld())
      throw new Error("CROSS_PROCESS_LEASE_SCOPE_INVALID");
    return await run();
  }
  const lease = await acquireVisibleProcessLease(key, "browser", null);
  if (!lease.ok) throw new Error(lease.reason);
  try { return await runWithHeldVisibleProcessLease(key, lease, run); }
  finally { await lease.release(); }
}
