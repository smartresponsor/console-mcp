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
console.log("LINUX_LISTENER_SUMMARY_REGRESSION_PASS");
