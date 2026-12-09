import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mock } from "node:test";

mock.module("node:net", { namedExports: {
  createConnection({ host, port }) {
    assert.equal(host, "127.0.0.1");
    const socket = new EventEmitter();
    socket.setTimeout = () => {};
    socket.destroy = () => {};
    queueMicrotask(() => socket.emit(port === 10001 ? "connect" : "error", new Error("fixture")));
    return socket;
  },
} });
let processInventoryAvailable = true;
mock.module("node:fs/promises", { namedExports: {
  readdir: async (path) => {
    assert.equal(path, "/proc");
    if (!processInventoryAvailable) throw new Error("synthetic inventory access error");
    return [];
  },
  readFile: async () => { throw new Error("no fixture process"); },
  stat: async () => { throw new Error("no fixture process"); },
} });
const { inspectLinuxBrowserSession } = await import("../dist/service/linux-browser-session.js");
const inputs = {
  healthUrls: [], includeBrowserProcesses: false, includeListeners: true,
  includeHealthUrls: false, includeRawDetails: false, timeoutMs: 100,
};
for (const [ports, status, open_count] of [
  [[10001], "LISTENERS_OPEN", 1],
  [[10001, 10002], "LISTENERS_PARTIAL", 1],
  [[10002], "LISTENERS_CLOSED", 0],
  [[], "LISTENERS_NOT_REQUESTED", 0],
]) {
  const { listeners } = await inspectLinuxBrowserSession({ ...inputs, ports });
  assert.equal(listeners.status, status);
  assert.equal(listeners.open_count, open_count);
  assert.equal(listeners.requested_count, ports.length);
}
const empty = await inspectLinuxBrowserSession({ ...inputs, ports: [], includeBrowserProcesses: true });
assert.equal(empty.browser.status, "BROWSER_PROCESSES_NOT_OBSERVED");
assert.equal(empty.summary.browser_process_count, 0);

processInventoryAvailable = false;
const partial = await inspectLinuxBrowserSession({ ...inputs, ports: [10001], includeBrowserProcesses: true, includeRawDetails: true });
assert.equal(partial.status, "BROWSER_SESSION_DIAGNOSTIC_PARTIAL");
assert.equal(partial.browser.status, "BROWSER_PROCESS_INVENTORY_UNAVAILABLE");
assert.equal(partial.summary.browser_process_count, null);
assert.equal(partial.summary.headless_browser_process_count, null);
assert.equal(partial.details.browser_processes, null);
assert.equal(partial.listeners.status, "LISTENERS_OPEN");
assert.equal(partial.listeners.open_count, 1);
assert.doesNotMatch(JSON.stringify(partial), /synthetic inventory access error/);
const skipped = await inspectLinuxBrowserSession({ ...inputs, ports: [], includeRawDetails: true });
assert.equal(skipped.browser.status, "BROWSER_PROCESSES_NOT_REQUESTED");
assert.equal(skipped.summary.browser_process_count, null);
console.log("LINUX_LISTENER_SUMMARY_REGRESSION_PASS");
