import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = fileURLToPath(new URL("../", import.meta.url));
const infrastructureRoot = path.resolve(process.env.MCP_INFRASTRUCTURE_ROOT || path.join(root, "..", "infrastructure"));
const suites = [
  ["catalog", "Infrastructure", "static", "Unique canonical declarations and runtime registration parity", [path.join(infrastructureRoot, "admission", "validate-console-tool-catalog.mjs"), root]],
  ["repo", "Repo Facade", "in-memory SDK", "Exact 8/39/41 profiles, review exclusions and schema parity", ["tool/repo-facade-projection-regression.mjs"]],
  ["git", "Repo", "disposable Git repository", "Ignored untracked-file preference does not hide local work", ["tool/git-peer-untracked-regression.mjs"]],
  ["windows", "Infrastructure", "synthetic Windows records", "Windows observation normalization; not Windows provider acceptance", ["tool/infrastructure-windows-supplements-regression.mjs"]],
  ["transport", "Transport", "disposable inbox", "Golden JSON bytes, idempotency and bounded rejection", ["tool/json-transport-regression.mjs"]],
  ["gallery", "Visual artifacts", "disposable files", "Incomplete evidence cannot display a false green status", ["tool/visual-gallery-presentation-regression.mjs"]],
  ["compiled", "Release", "disposable compiled trees", "Stable content hashes and rejection of overlapping inputs", ["--test", "tool/compare-compiled-output.test.mjs"]],
  ["database", "Database", "in-memory SDK registration", "Catalog, projection, read/write scopes and unknown-tool denial", ["tool/database-admission-regression.mjs"]],
  ["storage", "Visual artifacts", "disposable files", "Independent manifests and valid error counters", ["tool/visual-artifact-store-regression.mjs"]],
  ["web", "Browser", "synthetic outcome fixtures", "Typed denial, uncertainty and human-action evidence", ["tool/web-outcome-policy-regression.mjs"]],
  ["jev", "Looping", "synthetic shadow fixtures", "Failure and missing evidence remain distinct; no promotion", ["tool/jev-shadow-contract-regression.mjs"]],
].map(([id, ownerArea, fixture, invariant, args]) => ({ id, ownerArea, fixture, invariant, args }));

const cli = process.argv.slice(2);
if (cli.length > 1 || (cli.length && cli[0] !== "--list")) {
  console.error("Usage: node tool/console-source-acceptance.mjs [--list]");
  process.exit(2);
}
if (cli[0] === "--list") {
  console.log(JSON.stringify(suites, null, 2));
} else {
  const git = args => spawnSync("git", args, { cwd: root, encoding: "utf8", timeout: 10000 });
  const head = git(["rev-parse", "--verify", "HEAD"]);
  const status = git(["status", "--porcelain=v1", "--untracked-files=normal"]);
  const commit = head.status === 0 ? head.stdout.trim() : null;
  if (!commit || status.status !== 0) {
    console.error("A readable Git checkout is required for source acceptance.");
    process.exit(2);
  }
  if (status.stdout.length !== 0) {
    console.error("A clean Git checkout is required for source acceptance.");
    process.exit(2);
  }
  const checkedAt = new Date().toISOString();
  const build = spawnSync(process.execPath, ["node_modules/typescript/bin/tsc", "-p", "tsconfig.json"], {
    cwd: root, stdio: ["ignore", 2, 2], timeout: 180000,
  });
  const buildOk = build.status === 0 && !build.error;
  const results = buildOk ? suites.map(({ id, args }) => {
    const run = spawnSync(process.execPath, args, {
      cwd: root, stdio: ["ignore", 2, 2], timeout: 60000,
    });
    return {
      id,
      status: run.status === 0 && !run.error ? "passed" : run.error?.code === "ETIMEDOUT" ? "timed_out" : "failed",
      exitCode: run.status,
    };
  }) : [];
  const finalHead = git(["rev-parse", "--verify", "HEAD"]);
  const finalStatus = git(["status", "--porcelain=v1", "--untracked-files=normal"]);
  const sourceUnchanged = finalHead.status === 0 && finalHead.stdout.trim() === commit &&
    finalStatus.status === 0 && finalStatus.stdout.length === 0;
  const ok = buildOk && sourceUnchanged && results.every(result => result.status === "passed");
  console.log(JSON.stringify({
    ok, scope: "offline_source_fixtures", commit, checkedAt,
    platform: process.platform, node: process.version,
    checkoutClean: sourceUnchanged,
    buildPassed: buildOk, runtimeVerified: false, results,
  }, null, 2));
  if (!ok) process.exitCode = 1;
}
