import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createEnginePaths, getEngineStatus, listEngineTask, tailEngineEvent, getEngineTaskStatus, getEngineTaskHandoff, findActiveEngineTaskByChatBinding, findActiveEngineTaskByComponentWorkspace } from "../dist/engine/engine-core.js";

const root = await mkdtemp(path.join(os.tmpdir(), "engine-readonly-"));
const paths = createEnginePaths(root, root);
const id = "engine-readonly-fixture";
const input = { component: "fixture", workspacePath: root, chatId: "fixture-chat" };
try {
  const empty = await getEngineStatus(paths);
  assert.equal(empty.task_count, 0);
  assert.equal(empty.latest_event, null);
  assert.equal((await listEngineTask(paths)).count, 0);
  assert.equal((await tailEngineEvent(paths)).count, 0);
  assert.equal((await getEngineTaskStatus(paths, id)).error, "task_not_found");
  assert.equal((await getEngineTaskHandoff(paths, id)).error, "task_not_found");
  assert.equal(await findActiveEngineTaskByChatBinding(paths, input), null);
  assert.equal(await findActiveEngineTaskByComponentWorkspace(paths, input), null);
  assert.deepEqual(await readdir(root), [], "reads must not provision runtime state");
  // An unprovisioned observer may have no write access to its parent.
  if (process.platform === "linux" && process.getuid?.() !== 0) {
    await chmod(root, 0o500);
    try {
      assert.equal((await getEngineStatus(paths)).task_count, 0);
      assert.deepEqual(await readdir(root), []);
    } finally { await chmod(root, 0o700); }
  }
  await mkdir(paths.taskDir, { recursive: true });
  const file = path.join(paths.taskDir, id + ".json");
  const now = new Date().toISOString();
  const raw = JSON.stringify({ task_id: id, component: "fixture", workspace_path: root, chat_id: "fixture-chat", status: "queued", created_at: now, updated_at: now, dry_run: true });
  await writeFile(file, raw);
  assert.equal((await getEngineStatus(paths)).task_count, 1);
  assert.equal((await getEngineTaskStatus(paths, id)).task.task_id, id);
  assert.equal((await findActiveEngineTaskByChatBinding(paths, input)).task_id, id);
  assert.equal((await findActiveEngineTaskByComponentWorkspace(paths, input)).task_id, id);
  assert.equal(await readFile(file, "utf8"), raw);
  await assert.rejects(readdir(paths.logDir), { code: "ENOENT" });
  await mkdir(path.dirname(paths.logDir), { recursive: true });
  await writeFile(paths.logDir, "not a directory");
  await assert.rejects(getEngineStatus(paths), /ENGINE_READ_RUNTIME_NOT_DIRECTORY/);
  await rm(paths.logDir);
  if (process.platform === "linux" && process.getuid?.() !== 0) {
    await chmod(paths.runDir, 0o000);
    try { await assert.rejects(getEngineStatus(paths), { code: "EACCES" }); }
    finally { await chmod(paths.runDir, 0o700); }
  }
  console.log("ENGINE_READONLY_OBSERVATION_PASS");
} finally { await rm(root, { recursive: true, force: true }); }
