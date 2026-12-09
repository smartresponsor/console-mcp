import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const diagnostic = fileURLToPath(new URL("./git-ownership-diagnostic.mjs", import.meta.url));
function run(command, args, cwd) {
  return spawnSync(command, args, { cwd, encoding: "utf8", timeout: 10000 });
}
function inspect(path, env = process.env) {
  const r = spawnSync(process.execPath, [diagnostic, path], { cwd: process.cwd(), encoding: "utf8", timeout: 10000, env });
  assert.ok(r.stdout.trim(), r.stderr);
  return { code: r.status, result: JSON.parse(r.stdout) };
}
test("clean repository reports identity and safe Git status without mutation", () => {
  const dir = mkdtempSync(join(tmpdir(), "git-owner-clean-"));
  try {
    assert.equal(run("git", ["init", "-q"], dir).status, 0);
    const { code, result } = inspect(dir);
    assert.equal(code, 0);
    assert.equal(result.gitStatus.ok, true);
    assert.equal(result.classification, "OK");
    assert.equal(result.identity.euid, process.geteuid?.() ?? null);
    assert.equal(result.paths[0].targetUid, process.geteuid?.() ?? null);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test("non-repository fails closed with structured category", () => {
  const dir = mkdtempSync(join(tmpdir(), "git-owner-plain-"));
  try {
    const { code, result } = inspect(dir, { ...process.env, GIT_CEILING_DIRECTORIES: tmpdir() });
    assert.equal(code, 2);
    assert.equal(result.gitStatus.category, "NOT_GIT_REPOSITORY");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test("dirty linked worktree preserves changes and reports both Git directories", () => {
  const dir = mkdtempSync(join(tmpdir(), "git-owner-linked-"));
  const main = join(dir, "main");
  const linked = join(dir, "linked");
  try {
    mkdirSync(main);
    assert.equal(run("git", ["init", "-q"], main).status, 0);
    writeFileSync(join(main, "README"), "fixture");
    assert.equal(run("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "add", "README"], main).status, 0);
    assert.equal(run("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c","commit.gpgsign=false","commit", "-qm", "fixture"], main).status, 0);
    assert.equal(run("git", ["worktree", "add", "-qb", "fixture-linked", linked], main).status, 0);
    writeFileSync(join(linked, "README"), "local tracked change");
    writeFileSync(join(linked, "local-only"), "local untracked value");
    const status = () => {
      const r = run("git", ["--no-optional-locks", "status", "--porcelain=v1", "--untracked-files=normal"], linked);
      assert.equal(r.status, 0, r.stderr);
      return r.stdout;
    };
    const before = status();
    assert.match(before, /^ M README$/m);
    assert.match(before, /^\?\? local-only$/m);
    const { code, result } = inspect(linked);
    assert.equal(code, 0);
    assert.ok(result.paths.length >= 3);
    assert.ok(result.paths.some(p => p.path.split(/[\\/]/).includes("worktrees")));
    assert.equal(status(), before);
    assert.equal(readFileSync(join(linked, "README"), "utf8"), "local tracked change");
    assert.equal(readFileSync(join(linked, "local-only"), "utf8"), "local untracked value");
    assert.equal(result.gitStatus.ok, true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("dubious ownership is classified without suppressing Git protection", () => {
  const dir = mkdtempSync(join(tmpdir(), "git-owner-denied-"));
  try {
    const bin = join(dir, "bin");
    mkdirSync(bin);
    const fakeGit = join(bin, "git");
    writeFileSync(fakeGit, ["#!/bin/sh", "echo \"fatal: detected dubious ownership in repository\" >&2", "exit 128", ""].join("\n"));
    chmodSync(fakeGit, 0o755);
    const { code, result } = inspect(dir, { ...process.env, PATH: bin + ":" + process.env.PATH });
    assert.equal(code, 2);
    assert.equal(result.gitStatus.category, "GIT_OWNERSHIP_UNSAFE");
    assert.equal(result.classification, "GIT_TRUST_CONTEXT_MISMATCH");
    assert.equal(result.ownerMismatch, false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
