import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { scanConsoleRegistrations } from "./console-registration-ast.mjs";

const tempRoot = await mkdtemp(path.join(os.tmpdir(), "console-registration-ast-"));
try {
  const toolDir = path.join(tempRoot, "src", "tool");
  await mkdir(toolDir, { recursive: true });
  await writeFile(path.join(toolDir, "fixture.ts"), `
const decoy = "read_.fake.decoy";

export function registerFixture(server: any, unresolvedName: string): void {
  server.registerTool("read_.real.literal", {}, async () => ({}));
  registerParameterized(server, "read_.real.parameterized");
  for (const alias of [
    { name: "write.real.loop.one" },
    { name: "write.real.loop.two" },
  ] as const) {
    server.registerTool(alias.name, {}, async () => ({}));
  }
  server.registerTool(unresolvedName, {}, async () => ({}));
}

function registerParameterized(server: any, name: string): void {
  server.registerTool(name, {}, async () => ({}));
}
`, "utf8");

  await writeFile(path.join(tempRoot, "src", "index.ts"), 'import { registerFixture } from "./tool/fixture.js"; registerFixture(server);');
  const scan = await scanConsoleRegistrations(tempRoot);
  assert.deepEqual(scan.registeredNames, [
    "read_.real.literal",
    "read_.real.parameterized",
    "write.real.loop.one",
    "write.real.loop.two",
  ]);
  assert.equal(scan.registeredNames.includes("read_.fake.decoy"), false, "unregistered string literal must not count as registration");
  assert.equal(scan.unresolved.length, 1, "unknown dynamic registration must remain unresolved and fail closed");
  assert.match(scan.unresolved[0].reason, /unresolvedName/);

  // Unwired and type-only modules must not become advertised capabilities.
  await writeFile(path.join(toolDir, "draft.ts"), 'export type Draft = string; server.registerTool("read_.staged", {}, handler);');
  await writeFile(path.join(tempRoot, "src", "index.ts"), 'import "./tool/fixture.js"; import type { Draft } from "./tool/draft.js";');
  assert.equal((await scanConsoleRegistrations(tempRoot)).registeredNames.includes("read_.staged"), false);
  // Naming does not grant an exemption: wiring a draft into runtime exposes it.
  for (const statement of [
    'import "./tool/draft.js";',
    'export * from "./tool/draft.js";',
    'void import("./tool/draft.js");',
    'require("./tool/draft.js");',
  ]) {
    await writeFile(path.join(tempRoot, "src", "index.ts"), statement);
    assert.deepEqual((await scanConsoleRegistrations(tempRoot)).registeredNames, ["read_.staged"]);
  }
  // A reachable module may live below src/tool, not only directly in it.
  const nestedToolDir = path.join(toolDir, "group");
  const siblingDir = path.join(tempRoot, "src", "tooling");
  await mkdir(nestedToolDir);
  await mkdir(siblingDir);
  await writeFile(path.join(nestedToolDir, "reachable.ts"), 'server.registerTool("read_.nested.fixture.status", {}, handler);');
  await writeFile(path.join(nestedToolDir, "unwired.ts"), 'server.registerTool("read_.nested.unwired.status", {}, handler);');
  await writeFile(path.join(siblingDir, "sibling.ts"), 'server.registerTool("read_.sibling.fixture.status", {}, handler);');
  await writeFile(path.join(tempRoot, "src", "index.ts"),
    'import "./tool/group/reachable.js"; import "./tooling/sibling.js";');
  const nested = await scanConsoleRegistrations(tempRoot);
  assert.deepEqual(nested.registeredNames, ["read_.nested.fixture.status"],
    "inventory must include reachable nested tools without including siblings or unwired modules");
  assert.deepEqual(nested.runtimeToolFiles, ["group/reachable.ts"]);
  assert.equal(nested.registrations[0].file, "group/reachable.ts");

  const aliasFixture = path.join(toolDir, "shorthand.ts");
  const explicitAliases = `
    const name = "read_.fixture.shorthand.status";
    export function registerFixture(server: any, dynamicName: string): void {
      for (const alias of [{ name: name }]) {
        server.registerTool(alias.name, {}, async () => ({}));
      }
      for (const uncertainAlias of [{ dynamicName: dynamicName }]) {
        server.registerTool(uncertainAlias.dynamicName, {}, async () => ({}));
      }
    }
  `;
  await writeFile(path.join(tempRoot, "src", "index.ts"), 'import "./tool/shorthand.js";');
  await writeFile(aliasFixture, explicitAliases);
  const explicitInventory = await scanConsoleRegistrations(tempRoot);
  assert.deepEqual(explicitInventory.registeredNames, ["read_.fixture.shorthand.status"]);
  assert.equal(explicitInventory.unresolved.length, 1);
  await writeFile(aliasFixture,
    explicitAliases.replace("{ name: name }", "{ name }").replace("{ dynamicName: dynamicName }", "{ dynamicName }"));
  const shorthandInventory = await scanConsoleRegistrations(tempRoot);
  assert.deepEqual(shorthandInventory.registeredNames, explicitInventory.registeredNames,
    "Static shorthand property must resolve like the equivalent explicit assignment");
  assert.equal(shorthandInventory.unresolved.length, 1, "Unknown shorthand value must remain unresolved");
  assert.match(shorthandInventory.unresolved[0].reason, /dynamicName/);

  // A shared literal contract can be moved outside src/tool without weakening validation.
  await writeFile(path.join(tempRoot,"src","shared.ts"),
    'export const names=["read_.shared.viewport","write.shared.scroll"] as const; export const dynamic=[unknown];');
  await writeFile(path.join(toolDir,"imported.ts"),
    'import {names as tools,dynamic} from "../shared.js"; for(const n of tools){server.registerTool(n,{},handler);} for(const n of dynamic){server.registerTool(n,{},handler);}');
  await writeFile(path.join(tempRoot,"src","index.ts"),'import "./tool/imported.js";');
  const imported=await scanConsoleRegistrations(tempRoot);
  assert.deepEqual(imported.registeredNames,["read_.shared.viewport","write.shared.scroll"]);
  assert.equal(imported.unresolved.length,1);

  await writeFile(path.join(tempRoot, "src", "index.ts"), 'import "./tool/missing.js";');
  await assert.rejects(scanConsoleRegistrations(tempRoot), /Unresolved runtime import/);

  console.log(JSON.stringify({
    ok: true,
    status: "CONSOLE_REGISTRATION_AST_REGRESSION_GREEN",
    registeredNameCount: scan.registeredNames.length,
    unresolvedCount: scan.unresolved.length,
  }));
} finally {
  await rm(tempRoot, { recursive: true, force: true });
}
