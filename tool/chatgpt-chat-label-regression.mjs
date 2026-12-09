import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildChatGptTitlePrefix, buildPrefixedChatTitle, buildShortChatStamp, resolveChatGptComponentLabel, shouldRecordChatGptComponentChatToken } from "../dist/service/chatgpt-component-label.js";

assert.equal(buildShortChatStamp("6a44512a-11f0-83ea-9368-9b009d1a76c4"), "6a44512a11");
assert.equal(buildShortChatStamp("abc123_chat-guard"), "abc123chat");
assert.equal(buildShortChatStamp("bad"), null);

assert.equal(buildChatGptTitlePrefix("cataloging", "6a44512a11"), "[cataloging:6a44512a11]");
assert.equal(buildPrefixedChatTitle("[cataloging:6a44512a11]", "Deep RC plan"), "[cataloging:6a44512a11] Deep RC plan");
assert.equal(buildPrefixedChatTitle("[cataloging:6a44512a11]", "[vendoring:abc123cha] Deep RC plan"), "[cataloging:6a44512a11] Deep RC plan");
assert.equal(buildPrefixedChatTitle("[cataloging:6a44512a11]", ""), "[cataloging:6a44512a11] New chat");
const titlePrefix = "[cataloging:6a44512a11]";
const nearlyFull = "я".repeat(120 - titlePrefix.length - 2);
const beforeEmoji = titlePrefix + " " + nearlyFull;
assert.equal(beforeEmoji.length, 119);
assert.equal(buildPrefixedChatTitle(titlePrefix, nearlyFull + "🙂 more"), beforeEmoji);
const completeEmoji = buildPrefixedChatTitle(titlePrefix, nearlyFull.slice(1) + "🙂 more");
assert.equal(completeEmoji, titlePrefix + " " + nearlyFull.slice(1) + "🙂");
assert.equal(completeEmoji.length, 120);

assert.equal(shouldRecordChatGptComponentChatToken({ ok: true }), true);
assert.equal(shouldRecordChatGptComponentChatToken({ ok: false }), false);

const workspace = await mkdtemp(path.join(tmpdir(), "cmcp-chat-label-manifest-"));
const manifest = path.join(workspace, "composer.json");
const policy = { allowedRoots: [workspace] };
try {
  for (const fixture of [null, [], "package", 7, false, {}, { name: null }]) {
    await writeFile(manifest, JSON.stringify(fixture), "utf8");
    const resolved = await resolveChatGptComponentLabel(policy, workspace);
    assert.equal(resolved.ok, false);
    assert.equal(resolved.status, "CHAT_COMPONENT_LABEL_BLOCKED");
    assert.deepEqual(resolved.reasons, ["composer_name_missing"]);
    assert.equal(resolved.title_prefix, null);
  }

  const component = path.basename(workspace).toLowerCase();
  await writeFile(manifest, JSON.stringify({ name: "vendor/" + component }), "utf8");
  const resolved = await resolveChatGptComponentLabel(policy, workspace, "fixture-chat123");
  assert.equal(resolved.status, "CHAT_COMPONENT_LABEL_READY");
  assert.equal(resolved.component_token, component);
  assert.equal(resolved.title_prefix, "[" + component + ":fixturecha]");
} finally {
  await rm(workspace, { recursive: true, force: true });
}

console.log(JSON.stringify({ ok: true, status: "CHATGPT_CHAT_LABEL_REGRESSION_OK" }, null, 2));
