import fs from "node:fs";
import path from "node:path";

export function readConsoleSystemdCredential(env: NodeJS.ProcessEnv, name: "console-private-token" | "console-loop-token" | "console-browser-token" | "console-network-token" | "console-loop-facade-token", refusal: string): string {
  // The production secret is never passed in a process environment or used by
  // an unrelated listener. systemd provides the per-service credential.
  if (env.CONSOLE_MCP_MANAGED_RUNTIME !== "systemd" ||
      env.CREDENTIALS_DIRECTORY !== "/run/credentials/console-mcp.service")
    throw new Error(refusal);
  const directory = env.CREDENTIALS_DIRECTORY;
  const dir = fs.lstatSync(directory);
  if (!dir.isDirectory() || dir.isSymbolicLink() || (dir.mode & 0o022) !== 0 ||
      fs.realpathSync(directory) !== directory || dir.uid !== 0) throw new Error(refusal);
  const fd = fs.openSync(path.join(directory, name), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.nlink !== 1 || st.size < 64 || st.size > 65 ||
        (st.uid !== 0 && st.uid !== process.getuid?.()) || ![0o400, 0o440].includes(st.mode & 0o777))
      throw new Error(refusal);
    const raw = fs.readFileSync(fd, "utf8");
    return raw.endsWith("\n") ? raw.slice(0, -1) : raw;
  } finally { fs.closeSync(fd); }
}
