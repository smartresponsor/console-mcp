import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile, symlink, link } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { canonicalJsonSha256, deliverJsonArtifact } from "../dist/service/json-transport.js";

const artifact = { schemaVersion: "1.0", batchId: "2026-11-02-linkedin-daily-test", actions: [] };

test("JSON transport delivers once and is idempotent", async () => {
  const inbox = await mkdtemp(path.join(tmpdir(), "cmcp-json-inbox-"));
  try {
    const input = { destination: "linkedin-mcp/inbox", artifact, expectedSha256: canonicalJsonSha256(artifact) };
    const first = await deliverJsonArtifact(input, { "linkedin-mcp/inbox": { inboxPath: inbox } });
    const second = await deliverJsonArtifact(input, { "linkedin-mcp/inbox": { inboxPath: inbox } });
    assert.equal(first.status, "TRANSPORT_DELIVERED");
    assert.equal(second.status, "TRANSPORT_ALREADY_DELIVERED");
    assert.deepEqual(JSON.parse(await readFile(path.join(inbox, artifact.batchId + ".json"), "utf8")), artifact);
    assert.deepEqual(await readdir(inbox), [artifact.batchId + ".json"]);
  } finally { await rm(inbox, { recursive: true, force: true }); }
});
test("JSON transport rejects invalid hash, unknown destination and collisions", async () => {
  const inbox = await mkdtemp(path.join(tmpdir(), "cmcp-json-inbox-"));
  const registry = { "linkedin-mcp/inbox": { inboxPath: inbox } };
  try {
    const input = { destination: "linkedin-mcp/inbox", artifact, expectedSha256: canonicalJsonSha256(artifact) };
    await assert.rejects(() => deliverJsonArtifact({ ...input, expectedSha256: "0".repeat(64) }, registry), /HASH_MISMATCH/);
    await assert.rejects(() => deliverJsonArtifact({ ...input, destination: "../../other" }, registry), /DESTINATION_UNKNOWN/);
    await deliverJsonArtifact(input, registry);
    const other = { ...artifact, actions: [{ type: "follow" }] };
    await assert.rejects(() => deliverJsonArtifact({ ...input, artifact: other, expectedSha256: canonicalJsonSha256(other) }, registry), /BATCH_COLLISION/);
  } finally { await rm(inbox, { recursive: true, force: true }); }
});

test("JSON transport refuses symlink and hardlink idempotency targets",async()=>{
 const root=await mkdtemp(path.join(tmpdir(),"cmcp-json-safe-"));
 try{
  const inbox=path.join(root,"inbox");await (await import("node:fs/promises")).mkdir(inbox);
  const input={destination:"linkedin-mcp/inbox",artifact,expectedSha256:canonicalJsonSha256(artifact)};
  const registry={"linkedin-mcp/inbox":{inboxPath:inbox}};
  const other=path.join(root,"outside"),target=path.join(inbox,artifact.batchId+".json");
  await writeFile(other,JSON.stringify(artifact,null,2)+"\n");
  if(process.platform!=="win32"){
   await symlink(other,target);
   await assert.rejects(deliverJsonArtifact(input,registry),/EXISTING_FILE_UNSAFE/);
   await rm(target);
  }
  await link(other,target);
  await assert.rejects(deliverJsonArtifact(input,registry),/EXISTING_FILE_UNSAFE/);
  await rm(target);await writeFile(target,Buffer.alloc(1024*1024+1));
  await assert.rejects(deliverJsonArtifact(input,registry),/BATCH_COLLISION/);
  assert.equal((await readFile(other,"utf8")),JSON.stringify(artifact,null,2)+"\n");
 }finally{await rm(root,{recursive:true,force:true});}
});

test("JSON transport hashes and preserves the exact UTF-8 inbox bytes", async () => {
  const inbox = await mkdtemp(path.join(tmpdir(), "cmcp-json-wire-"));
  const destination = "test-consumer/inbox";
  const registry = { [destination]: { inboxPath: inbox } };
  const wireArtifact = {
    schemaVersion: "1.0",
    batchId: "transport-wire-bytes",
    payload: { caption: "café ☕", steps: ["one", "two"] },
  };
  // Pin the wire bytes and digest separately from the producer's serializer.
  const bytes = Buffer.from([
    "{",
    '  "schemaVersion": "1.0",',
    '  "batchId": "transport-wire-bytes",',
    '  "payload": {',
    '    "caption": "café ☕",',
    '    "steps": [',
    '      "one",',
    '      "two"',
    "    ]",
    "  }",
    "}",
    "",
  ].join("\n"), "utf8");
  const digest = "b6ef54037314ff01380d0e91951c12ad8df3bb1d5493aa607a62a27a0a87d491";
  const input = { destination, artifact: wireArtifact, expectedSha256: digest };
  const stored = path.join(inbox, wireArtifact.batchId + ".json");
  try {
    assert.equal(canonicalJsonSha256(wireArtifact), digest);
    const first = await deliverJsonArtifact(input, registry);
    const replay = await deliverJsonArtifact(input, registry);
    assert.equal(first.status, "TRANSPORT_DELIVERED");
    assert.equal(replay.status, "TRANSPORT_ALREADY_DELIVERED");
    for (const receipt of [first, replay]) {
      assert.equal(receipt.sha256, digest);
      assert.equal(receipt.bytes, bytes.length);
    }

    // Objects with reordered fields can be equal as JSON values, but they
    // are not a replay under the byte-for-byte inbox contract.
    const reordered = { ...wireArtifact, payload: { steps: ["one", "two"], caption: "café ☕" } };
    const reorderedDigest = canonicalJsonSha256(reordered);
    assert.deepEqual(reordered, wireArtifact);
    assert.notEqual(reorderedDigest, digest);
    await assert.rejects(
      () => deliverJsonArtifact({ ...input, artifact: reordered, expectedSha256: reorderedDigest }, registry),
      /TRANSPORT_BATCH_COLLISION/,
    );
    assert.deepEqual(await readFile(stored), bytes);
    assert.deepEqual(await readdir(inbox), [wireArtifact.batchId + ".json"]);
  } finally {
    await rm(inbox, { recursive: true, force: true });
  }
});

test("JSON transport enforces the wire byte limit, not the JavaScript string length", async () => {
  const inbox = await mkdtemp(path.join(tmpdir(), "cmcp-json-size-"));
  const destination = "test-consumer/inbox";
  const registry = { [destination]: { inboxPath: inbox } };
  const maxBytes = 1024 * 1024;
  const multibyte = "☕";
  function fixture(batchId, byteCount) {
    const prefix = '{\n  "batchId": "' + batchId + '",\n  "payload": "';
    const suffix = '"\n}\n';
    const budget = byteCount - Buffer.byteLength(prefix + suffix, "utf8");
    const width = Buffer.byteLength(multibyte, "utf8");
    const payload = multibyte.repeat(Math.floor(budget / width)) + "a".repeat(budget % width);
    return { artifact: { batchId, payload }, wire: prefix + payload + suffix };
  }
  const accepted = fixture("wire-size-max", maxBytes);
  const rejected = fixture("wire-size-big", maxBytes + 1);
  const send = (artifact) => deliverJsonArtifact(
    { destination, artifact, expectedSha256: canonicalJsonSha256(artifact) }, registry,
  );
  try {
    assert.equal(Buffer.byteLength(accepted.wire, "utf8"), maxBytes);
    assert.equal(Buffer.byteLength(rejected.wire, "utf8"), maxBytes + 1);
    assert.ok(rejected.wire.length < maxBytes);
    await assert.rejects(send(rejected.artifact), /TRANSPORT_SIZE_EXCEEDED/);
    assert.deepEqual(await readdir(inbox), []);
    const result = await send(accepted.artifact);
    assert.equal(result.status, "TRANSPORT_DELIVERED");
    assert.equal(result.bytes, maxBytes);
    const name = accepted.artifact.batchId + ".json";
    assert.deepEqual(await readFile(path.join(inbox, name)), Buffer.from(accepted.wire, "utf8"));
    assert.deepEqual(await readdir(inbox), [name]);
  } finally {
    await rm(inbox, { recursive: true, force: true });
  }
});

test("JSON transport reports an unavailable configured inbox without provisioning it", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "cmcp-json-unavailable-"));
  const inbox = path.join(root, "inbox");
  const destination = "test-consumer/inbox";
  const registry = { [destination]: { inboxPath: inbox } };
  const input = { destination, artifact, expectedSha256: canonicalJsonSha256(artifact) };
  try {
    await assert.rejects(deliverJsonArtifact(input, registry), { message: "TRANSPORT_INBOX_UNAVAILABLE" });
    assert.deepEqual(await readdir(root), []);

    await writeFile(inbox, "fixture file");
    await assert.rejects(deliverJsonArtifact(input, registry), { message: "TRANSPORT_INBOX_UNAVAILABLE" });
    assert.equal(await readFile(inbox, "utf8"), "fixture file");

    await rm(inbox);
    await mkdir(inbox);
    assert.equal((await deliverJsonArtifact(input, registry)).status, "TRANSPORT_DELIVERED");
    assert.deepEqual(await readdir(inbox), [artifact.batchId + ".json"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
