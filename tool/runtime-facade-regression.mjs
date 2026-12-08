import assert from "node:assert/strict";
import { CanonicalToolRegistry } from "../dist/engine/canonical-tool-registry.js";
import { buildChatGptFacadeProjections } from "../dist/engine/mcp-facades.js";
import { listToolAdmissionDeclarations } from "../dist/engine/tool-admission.js";

const historical = {
  runtime: [
    "read_.runtime.browser.status",
    "read_.runtime.chatgpt.session.status",
    "read_.runtime.desktop.agent.status",
    "read_.runtime.desktop.preflight",
    "read_.runtime.environment.status",
    "read_.runtime.watchdog.freshness",
    "read_.runtime.watchdog.loop.status",
    "read_.runtime.watchdog.status",
    "write.runtime.desktop.heartbeat",
  ],
  browser: [
    "read_.browser.auth0.tenant.advanced.inspect",
    "read_.browser.chatgpt.conversation.history",
    "read_.browser.chatgpt.settings.plugin.create.inspect",
    "write.browser.auth0.api.create.fill",
    "write.browser.auth0.api.create.submit",
    "write.browser.chatgpt.settings.plugin.create.submit",
  ],
};

const declarations = listToolAdmissionDeclarations().filter(tool => tool.lifecycle !== "retired");
const registry = CanonicalToolRegistry.build(sink => {
  // Only construct the projection. Never dispatch a real browser or runtime tool.
  for (const { name } of declarations) sink.registerTool(name, {}, async () => {
    throw new Error("Projection fixture must not execute a handler");
  });
});
const projections = buildChatGptFacadeProjections(registry, "/mcp/");
for (const [group, expectedHistorical] of Object.entries(historical)) {
  const projection = projections.get(`/mcp/${group}`);
  assert.ok(projection, `missing grouped route: ${group}`);
  const expected = declarations
    .filter(tool => tool.consumers.includes("chatgpt") && tool.name.split(".")[1] === group)
    .map(tool => tool.name).sort();
  assert.deepEqual([...projection.toolNames].sort(), expected);
  for (const name of expectedHistorical) {
    assert.ok(projection.toolNames.has(name), `${group} lost historically missing tool ${name}`);
    const other = group === "runtime" ? "browser" : "runtime";
    assert.ok(!projections.get(`/mcp/${other}`)?.toolNames.has(name), `${name} leaked into ${other}`);
  }
  console.log(`GROUPED_FACADE_PROJECTION_PASS ${group} total=${expected.length} historical=${expectedHistorical.length}`);
}
