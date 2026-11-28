#!/usr/bin/env node
// Read-only Git ownership diagnostic. No safe.directory overrides, chown, or config writes.
import { lstatSync, readSync, statSync, openSync, fstatSync, closeSync, constants } from "node:fs";
import { resolve, dirname } from "node:path";
import { spawnSync } from "node:child_process";

const workspace = resolve(process.argv[2] ?? process.cwd());
if (process.argv.length > 3) {
  process.stderr.write("Usage: node tool/git-ownership-diagnostic.mjs [workspace]\n");
  process.exit(64);
}
function statPath(path) {
  try {
    const s = lstatSync(path);
    const target = s.isSymbolicLink() ? statSync(path) : s;
    return { path, uid: s.uid, gid: s.gid, targetUid: target.uid, targetGid: target.gid, mode: (s.mode & 0o7777).toString(8), symbolicLink: s.isSymbolicLink() };
  } catch (e) { return { path, error: e.code ?? "STAT_FAILED" }; }
}
// Only read bounded regular metadata; never open a symlink or FIFO.
function readMetadata(file){
  const before=lstatSync(file);
  if(!before.isFile()||before.nlink!==1||before.size>16384)throw new Error("METADATA_UNVERIFIED");
  const flags=process.platform==="linux"?constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK:constants.O_RDONLY;
  const fd=openSync(file,flags);
  try{
    const info=fstatSync(fd);
    if(!info.isFile()||info.dev!==before.dev||info.ino!==before.ino||info.size!==before.size)throw new Error("METADATA_UNVERIFIED");
    const bytes=Buffer.alloc(before.size);
    let offset=0;
    while(offset<bytes.length){
      const count=readSync(fd,bytes,offset,bytes.length-offset,offset);
      if(count===0)throw new Error("METADATA_UNVERIFIED");
      offset+=count;
    }
    const same=(a,b)=>a.dev===b.dev&&a.ino===b.ino&&a.mode===b.mode&&a.nlink===b.nlink&&a.size===b.size&&a.mtimeMs===b.mtimeMs&&a.ctimeMs===b.ctimeMs;
    if(!same(before,fstatSync(fd))||!same(before,lstatSync(file)))throw new Error("METADATA_UNVERIFIED");
    return bytes.toString("utf8");
  }finally{closeSync(fd);}
}
function git(args) {
  const r = spawnSync("git", ["--no-optional-locks","-c","safe.directory=","-c","core.fsmonitor=false",...args], {
    cwd: workspace, encoding: "utf8", timeout: 8000,
    env: { ...Object.fromEntries(Object.entries(process.env).filter(([k])=>!k.startsWith("GIT_"))), GIT_CONFIG_NOSYSTEM:"1",GIT_CONFIG_GLOBAL:process.platform==="win32"?"NUL":"/dev/null",GIT_CEILING_DIRECTORIES:dirname(workspace),GIT_OPTIONAL_LOCKS:"0",GIT_TERMINAL_PROMPT:"0" },
  });
  const stderr = r.stderr ?? "";
  return {
    ok: r.status === 0,
    exitCode: r.status,
    category: /detected dubious ownership/i.test(stderr) ? "GIT_OWNERSHIP_UNSAFE"
      : /not a git repository/i.test(stderr) ? "NOT_GIT_REPOSITORY"
      : r.error ? "EXEC_FAILURE" : r.status === 0 ? "OK" : "GIT_COMMAND_FAILED",
    // Do not emit arbitrary Git output: it can include credentials or environment details.
  };
}
const gitfile = resolve(workspace, ".git");
let gitDir;
try {
  const s = lstatSync(gitfile);
  if (s.isDirectory()) gitDir = gitfile;
  else if (s.isFile()) {
    const match = /^gitdir:\s*(.+)\s*$/m.exec(readMetadata(gitfile));
    if (match) gitDir = resolve(dirname(gitfile), match[1].trim());
  }
} catch {}
let commonDir;
if (gitDir) {
  try {
    const line = readMetadata(resolve(gitDir, "commondir")).trim();
    commonDir = resolve(gitDir, line);
  } catch { commonDir = gitDir; }
}
const identity = {
  uid: process.getuid?.() ?? null,
  euid: process.geteuid?.() ?? null,
  gid: process.getgid?.() ?? null,
  egid: process.getegid?.() ?? null,
  groups: process.getgroups?.() ?? [],
};
const inspected = [workspace, gitfile, gitDir, commonDir].filter(Boolean);
const paths = [...new Set(inspected)].map(statPath);
const root = paths[0];
const mismatch = root.targetUid != null && identity.euid != null && root.targetUid !== identity.euid;
const status = git(["rev-parse", "--show-toplevel"]);
const result = {
  schemaVersion: 1,
  workspace,
  identity,
  paths,
  ownerMismatch: mismatch,
  diagnosticProbe: "rev-parse --show-toplevel; not a worktree status or ownership authorization",
  gitConfigContext: {
    inheritedContextOnly:true,
    probeUsesIsolatedConfig:true,
    homeConfigured: Boolean(process.env.HOME),
    globalConfigOverride: Boolean(process.env.GIT_CONFIG_GLOBAL),
    systemConfigOverride: Boolean(process.env.GIT_CONFIG_SYSTEM),
    noSystemConfig: process.env.GIT_CONFIG_NOSYSTEM === "1",
    configEnvironmentOverrides: Object.keys(process.env).filter(k => /^GIT_CONFIG_(COUNT|KEY_[0-9]+|VALUE_[0-9]+)$/.test(k)).length,
  },
  gitStatus: status,
  classification: status.category === "GIT_OWNERSHIP_UNSAFE"
    ? (mismatch ? "OWNER_UID_MISMATCH" : "GIT_TRUST_CONTEXT_MISMATCH")
    : status.category,
  note: "Diagnostic only; no trust exceptions or filesystem changes performed.",
};
process.stdout.write(JSON.stringify(result, null, 2) + "\n");
process.exitCode = status.ok ? 0 : 2;
