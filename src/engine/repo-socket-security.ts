import fs from "node:fs";
import path from "node:path";

/** Fail-closed preflight for an opt-in Repo Facade Unix socket. No filesystem mutation. */
export function assertRepoSocketPreflight(socketPath: string, expectedUid: number, expectedGid: number): void {
  if (!Number.isSafeInteger(expectedUid) || expectedUid < 0 || !Number.isSafeInteger(expectedGid) || expectedGid < 0) {
    throw new Error("Invalid Repo socket UID/GID");
  }
  if (!path.isAbsolute(socketPath) || path.normalize(socketPath) !== socketPath) {
    throw new Error("Repo socket path must be absolute and normalized");
  }
  const parent = path.dirname(socketPath);
  for (let current = parent; ; current = path.dirname(current)) {
    const ancestor = fs.lstatSync(current);
    if (!ancestor.isDirectory() || ancestor.isSymbolicLink()) throw new Error("Repo socket ancestor is not a real directory");
    if (current === path.dirname(current)) break;
  }
  const stat = fs.lstatSync(parent);
  if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== expectedUid || stat.gid !== expectedGid || (stat.mode & 0o777) !== 0o710) {
    throw new Error("Repo socket parent ownership or mode mismatch");
  }
  if (fs.existsSync(socketPath)) {
    throw new Error("Repo socket path already exists; refusing to unlink");
  }
  try {
    fs.lstatSync(socketPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return;
  }
  throw new Error("Repo socket path already exists");
}
