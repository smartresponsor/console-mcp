import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { loadConsolePolicy } from "../dist/Policy/ConsolePolicy.js";
import { registerGitInspectionTools } from "../dist/tool/git-inspection.js";

if (process.platform === "win32") {
  console.log("GIT_COMMIT_OWNERSHIP_FIXTURE_SKIPPED_WINDOWS");
} else {
  const temp = await realpath(await mkdtemp(path.join(os.tmpdir(), "git-commit-ownership-")));
  const bin = path.join(temp, "bin");
  const workspace = path.join(temp, "fixture-repo");
  const log = path.join(workspace, "fixture-call-log");
  const savedPath = process.env.PATH;
  const policy = await loadConsolePolicy(fileURLToPath(new URL("../", import.meta.url)));
  try {
    await mkdir(bin);
    await mkdir(workspace);
    await writeFile(path.join(bin, "git"), [
      "#!/bin/sh",
      'printf "%s\\n" "$1" >> fixture-call-log',
      'IFS= read -r expectedStage < fixture-stage',
      'if [ "$1" = "$expectedStage" ]; then',
      '  IFS= read -r failureMessage < fixture-stderr',
      '  printf "%s\\n" "$failureMessage" >&2',
      "  exit 128",
      "fi",
      'test "$1" = add',
      "",
    ].join("\n"), { mode: 0o700 });
    process.env.PATH = bin + path.delimiter + (savedPath ?? "");
    const cases = [
      ["add", "fatal: detected dubious ownership in repository at 'fixture'", "GIT_OWNERSHIP_UNSAFE", ["add"]],
      ["commit", "fatal: detected dubious ownership in repository at 'fixture'", "GIT_OWNERSHIP_UNSAFE", ["add", "commit"]],
      ["add", "fatal: not a git repository", undefined, ["add"]],
    ];
    for (const [stage, stderr, expected, commands] of cases) {
      await writeFile(log, "");
      await writeFile(path.join(workspace, "fixture-stage"), stage + "\n");
      await writeFile(path.join(workspace, "fixture-stderr"), stderr + "\n");
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      const server = new McpServer({ name: "git-ownership-fixture", version: "1" });
      const client = new Client({ name: "git-ownership-check", version: "1" });
      try {
        registerGitInspectionTools(server, { ...policy, workspaceRoot: temp, allowedRoots: [workspace] },
          { mode: "bearer", bearerTokens: ["fixture-only-not-a-deployed-credential"] });
        await server.connect(serverTransport);
        await client.connect(clientTransport);
        const result = await client.callTool({ name: "write.repo.git.commit.signed",
          arguments: { workspacePath: workspace, files: ["fixture.txt"], message: "fixture only" } });
        const body = JSON.parse(result.content.find(item => item.type === "text").text);
        assert.equal(body.ok, false);
        assert.equal(body.stage, stage);
        assert.equal(body.status, expected);
        assert.equal(body.exitCode, 128);
        assert.deepEqual((await readFile(log, "utf8")).trim().split("\n"), commands);
      } finally {
        await client.close();
        await server.close();
      }
    }
    console.log("GIT_COMMIT_OWNERSHIP_REFUSAL_PASS cases=3");
  } finally {
    if (savedPath === undefined) delete process.env.PATH;
    else process.env.PATH = savedPath;
    await rm(temp, { recursive: true, force: true });
  }
}
