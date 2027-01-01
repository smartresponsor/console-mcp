import { createServer, type IncomingMessage, type ServerResponse, type Server } from "node:http";
import fs from "node:fs";
import path from "node:path";
import { assertRepoSocketPreflight } from "./repo-socket-security.js";

/** Experimental isolated UDS listener; not wired to production startup. */
export async function startRepoSocketListener(options: {
  socketPath: string;
  expectedUid: number;
  expectedGid: number;
  grouped?: boolean;
  handler: (req: IncomingMessage, res: ServerResponse) => void;
}): Promise<Server> {
  assertRepoSocketPreflight(options.socketPath, options.expectedUid, options.expectedGid);
  if (options.grouped && (options.expectedGid <= 0 || !(process.getgroups?.() ?? []).includes(options.expectedGid))) throw new Error("Repo dedicated group not effective");
  const originalParent = fs.lstatSync(path.dirname(options.socketPath));
  const server = createServer((req, res) => {
    if (req.url !== "/mcp/repo" || req.method !== "POST") {
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("Not found");
      return;
    }
    options.handler(req, res);
  });
  try {
    const previousUmask = process.umask(0o177);
    try {
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(options.socketPath, () => {
          server.off("error", reject);
          resolve();
        });
      });
    } finally {
      process.umask(previousUmask);
    }
    const stat = fs.lstatSync(options.socketPath);
    const parent = fs.lstatSync(path.dirname(options.socketPath));
    if (!stat.isSocket() || stat.isSymbolicLink() || stat.uid !== options.expectedUid ||
        parent.uid !== options.expectedUid || parent.gid !== options.expectedGid || (parent.mode & 0o777) !== 0o710 ||
        parent.ino !== originalParent.ino || parent.dev !== originalParent.dev) {
      throw new Error("Repo socket post-bind verification failed");
    }
    if (options.grouped) {
      if (stat.gid !== options.expectedGid) fs.chownSync(options.socketPath, options.expectedUid, options.expectedGid);
      fs.chmodSync(options.socketPath, 0o660);
    }
    const secured = fs.lstatSync(options.socketPath);
    if (secured.ino !== stat.ino || secured.dev !== stat.dev || (options.grouped && secured.gid !== options.expectedGid) || (secured.mode & 0o777) !== (options.grouped ? 0o660 : 0o600)) {
      throw new Error("Repo socket inode changed during setup");
    }
    return server;
  } catch (error) {
    if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
    throw error;
  }
}
