import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { runChatGptWatchProbe, runChatGptRunLoopPlan } from "../dist/tool/chatgpt-message-capture.js";

const chatId = "12345678-1234-4321-8123-123456789abc";
const otherChatId = "87654321-4321-4321-8123-abcdef123456";
const fixtureTarget = (id, chat = chatId) => ({
  id, type: "page", url: `https://chatgpt.com/c/${chat}`,
  webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/page/${id}`,
});
let inventory = [];
let failedInventory = false;
let failEvaluate = false;
let evaluations = 0;
const server = createServer((req, res) => {
  assert.equal(req.url, "/json/list");
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify(failedInventory ? { unavailable: true } : inventory));
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const port = server.address().port;
const originalWebSocket = globalThis.WebSocket;
globalThis.WebSocket = class {
  constructor(url) {
    assert.equal(url, `ws://127.0.0.1:${port}/devtools/page/exact`);
    queueMicrotask(() => this.onopen?.());
  }
  send(raw) {
    const request = JSON.parse(raw);
    assert.equal(request.method, "Runtime.evaluate");
    evaluations++;
    queueMicrotask(() => this.onmessage?.({ data: JSON.stringify(failEvaluate
      ? { id: 1, error: { message: "fixture CDP failure" } }
      : { id: 1, result: { result: { value: {
          messages: [{ role: "assistant", text: "fixture" }],
          composerActionMode: "send",
        } } } }) }));
  }
  close() {}
};
const watch = (extra = {}) => runChatGptWatchProbe({
  ports: [port], requireChatId: true, maxMessages: 5, timeoutMs: 1000,
  phase: "startup", taskClass: "startup_light", attempt: 0, ...extra,
});
const assertUnbound = (result, bindingStatus) => {
  assert.equal(result.ok, false);
  assert.equal(result.status, "CHAT_BINDING_LOST");
  assert.equal(result.binding_status, bindingStatus);
  assert.equal(result.target, null);
  assert.equal(result.probe, null);
  assert.equal(result.decision.evidence.devtools_ok, true);
  assert.equal(result.decision.evidence.chat_binding_ok, false);
  assert.equal(result.decision.next_action, "STOP_FOR_USER_OR_REBIND");
  assert.ok(result.decision.soft_recovery_actions.includes("RE_BIND_CHAT"));
  assert.ok(!result.decision.soft_recovery_actions.includes("REFRESH_PAGE"));
  const plan = runChatGptRunLoopPlan({
    phase: "startup", taskClass: "startup_light", iteration: 0,
    maxIterations: 3, attempt: 0, watchStatus: result.decision.status,
    watchNextAction: result.decision.next_action,
  });
  assert.equal(plan.status, "CHAT_BINDING_LOST");
  assert.equal(plan.next_action, "STOP_FOR_USER");
  assert.equal(plan.next_iteration, 0);
};
try {
  inventory = [fixtureTarget("exact"), fixtureTarget("other", otherChatId)];
  assertUnbound(await watch(), "NEED_EXACT_BINDING");
  assertUnbound(await watch({ preferredChatId: "missing-chat" }), "NEED_EXACT_BINDING");
  inventory = [fixtureTarget("exact"), fixtureTarget("duplicate")];
  assertUnbound(await watch({ preferredChatId: chatId }), "CHAT_BINDING_AMBIGUOUS");
  inventory = [fixtureTarget("exact"), fixtureTarget("other", otherChatId)];
  assertUnbound(await watch({ preferredChatId: otherChatId, expectedTargetId: "exact" }), "CHAT_TARGET_BINDING_MISMATCH");
  assertUnbound(await watch({ preferredChatId: "missing-chat", expectedTargetId: "exact" }), "CHAT_TARGET_BINDING_MISMATCH");
  inventory = [fixtureTarget("exact"), fixtureTarget("exact", otherChatId)];
  assertUnbound(await watch({ preferredChatId: chatId, expectedTargetId: "exact" }), "TARGET_BINDING_AMBIGUOUS");
  assert.equal(evaluations, 0, "unbound requests must not evaluate any page");

  inventory = [];
  assertUnbound(await watch(), "NEED_EXACT_BINDING");
  failedInventory = true;
  const unavailable = await watch();
  assert.equal(unavailable.ok, false);
  assert.equal(unavailable.status, "TRANSPORT_UNHEALTHY");
  assert.equal(unavailable.decision.evidence.devtools_ok, false);
  assert.equal(unavailable.decision.next_action, "STOP_FOR_USER_OR_REFRESH");
  assert.equal(evaluations, 0);

  failedInventory = false;
  inventory = [fixtureTarget("exact"), fixtureTarget("other", otherChatId)];
  const exact = await watch({ preferredChatId: chatId, expectedTargetId: "exact" });
  assert.equal(exact.ok, true);
  assert.equal(exact.status, "STARTUP_READY");
  assert.equal(exact.selected.id, "exact");
  assert.equal(evaluations, 1);

  const rebound = await watch({ preferredChatId: chatId, expectedTargetId: "closed-target" });
  assert.equal(rebound.ok, true);
  assert.equal(rebound.selected.id, "exact");
  assert.equal(evaluations, 2);

  failEvaluate = true;
  const broken = await watch({ preferredChatId: chatId, expectedTargetId: "exact" });
  assert.equal(broken.ok, false);
  assert.equal(broken.status, "TRANSPORT_UNHEALTHY");
  assert.equal(broken.decision.evidence.devtools_ok, false);
  assert.equal(broken.decision.evidence.chat_binding_ok, true);
  assert.equal(evaluations, 3);
  console.log(JSON.stringify({ ok: true, cases: 11, exactBindingPreserved: true }));
} finally {
  globalThis.WebSocket = originalWebSocket;
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}
