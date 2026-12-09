import assert from "node:assert/strict";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, join, posix, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const documents = [
  "README.md",
  "docs/architecture.md",
  "docs/security.md",
  "docs/bootstrap-windows.md",
  "docs/restore-windows.md",
  "docs/operations.md",
  "docs/operational-health.md",
  "docs/codex-local-bearer.md",
  "docs/chatgpt-oauth-auth0.md",
  "docs/cloudflared-tunnel.md",
  "docs/runtime-port-authority.md",
  "docs/repo-facade-orchestration-adr.md",
  "docs/repo-facade-projection-matrix.md",
  "docs/repo-facade-topology.md",
  "docs/repo-facade-rollback-regression.md",
  "ops/auth0/checklist.md",
  "ops/windows/bootstrap-checklist.md",
  "ops/ubuntu/runbook/bootstrap.md",
];
function withoutFences(markdown) {
  let opener = null;
  return markdown.split("\n").map((line) => {
    const candidate = /^ {0,3}(\x60{3,}|~{3,})(.*)$/.exec(line);
    if (opener) {
      if (candidate && candidate[1][0] === opener[0] && candidate[1].length >= opener.length &&
          /^[ \t]*$/.test(candidate[2])) opener = null;
      return "";
    }
    // Backtick fences cannot include a backtick in their info string.
    if (candidate && (candidate[1][0] === "~" || !candidate[2].includes("\x60"))) {
      opener = candidate[1];
      return "";
    }
    return line;
  }).join("\n");
}

function headings(markdown) {
  const used = new Set();
  const nextSuffix = new Map();
  for (const [, heading] of withoutFences(markdown).matchAll(/^#{1,6}[ \t]+(.+?)[ \t]*#*[ \t]*$/gm)) {
    const base = heading.toLowerCase().replace(/[^\p{L}\p{N} _-]/gu, "").replace(/\s+/g, "-");
    let suffix = nextSuffix.get(base) ?? 1;
    let anchor = base;
    // GitHub appends a number to duplicate anchors, skipping occupied ones.
    while (used.has(anchor)) anchor = base + "-" + suffix++;
    nextSuffix.set(base, suffix);
    used.add(anchor);
  }
  return used;
}

function devConsoleCommands(source) {
  const block = source.match(/\[ValidateSet\(([^\r]*?)\)\][ \t]*\n[ \t]*\[string\]\$Command\b/)?.[1] ?? "";
  return new Set([...block.matchAll(/^[ \t]*'([a-z0-9-]+)'[ \t]*,?[ \t]*$/gim)].map((match) => match[1].toLowerCase()));
}

function check({ read, exists, scripts, powershellCommands, selected = documents }) {
  const problems = [];
  for (const file of selected) {
    const markdown = read(file);
    const commands = new Set([...markdown.matchAll(/\bnpm run\s+([a-z0-9_:-]+(?:\.[a-z0-9_:-]+)*)/gi)].map((m) => m[1]));
    for (const name of commands) {
      if (!Object.hasOwn(scripts, name) || typeof scripts[name] !== "string") {
        problems.push(file + ": missing npm script " + name);
      }
    }
    const psExamples = new Set([...markdown.matchAll(/(?:^|[ \t])-File[ \t]+(?:\.[\\/])?tool[\\/]dev-console\.ps1[ \t]+([a-z0-9-]+)/gi)].map((match) => match[1].toLowerCase()));
    for (const command of psExamples) {
      if (!powershellCommands.has(command)) problems.push(file + ": unknown dev-console command " + command);
    }
    // This is intentionally a single-line inline-link check, not a Markdown parser.
    const inlineLink = /\]\(([^)\s]+)(?:[ \t]+(?:"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|\((?:\\.|[^()\\\r\n])*\)))?[ \t]*\)/g;
    for (const [, href] of withoutFences(markdown).matchAll(inlineLink)) {
      if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(href)) continue;
      const [rawPath, rawAnchor] = href.split("#", 2);
      let target, anchor, decodedPath;
      try {
        decodedPath = decodeURIComponent(rawPath);
        target = decodedPath ? posix.normalize(posix.join(posix.dirname(file), decodedPath)) : file;
        anchor = rawAnchor ? decodeURIComponent(rawAnchor) : "";
      } catch {
        problems.push(file + ": invalid link encoding " + href);
        continue;
      }
      if (target === ".." || target.startsWith("../") || decodedPath.startsWith("/") || target.includes("\\")) {
        problems.push(file + ": link leaves the repository " + href);
      } else if (!exists(target)) {
        problems.push(file + ": missing link target " + href);
      } else if (anchor && /\.md$/i.test(target) && !headings(read(target)).has(anchor)) {
        problems.push(file + ": missing Markdown heading " + href);
      }
    }
  }
  return problems;
}

function selfTest() {
  const files = new Map([
    ["README.md", "# Build From Source\nnpm run build\n[architecture](docs/architecture.md)\n"],
    ["docs/architecture.md", "# Architecture\n[build](../README.md#build-from-source)\n"],
  ]);
  const fixture = {
    powershellCommands: devConsoleCommands("[ValidateSet(\n  'status'\n  # 'retired',\n)]\n[string]$Command = 'status'"),
    scripts: { build: "tsc" }, read: (file) => files.get(file), exists: (file) => files.has(file),
    selected: [...files.keys()],
  };
  files.set("README.md", files.get("README.md") + "pwsh -File .\\tool\\dev-console.ps1 status\n");
  files.set("README.md", files.get("README.md") +
    "[explicit suffix](docs/architecture.md#setup-1)\n[repeat](docs/architecture.md#repeat-1)\n[after collision](docs/architecture.md#setup-2)\n");
  files.set("docs/architecture.md", files.get("docs/architecture.md") +
    "## Setup-1\n\n## Setup\n\n## Setup\n\n## Repeat\n\n## Repeat\n");
  const fence = String.fromCharCode(96).repeat(3);
  const withExamples = files.get("docs/architecture.md") +
    fence + "md\n[ignored example](missing-inside-fence.md)\n" + fence + String.fromCharCode(96) +
    "\n## Real Heading\n~~~md\n[ignored tail](missing-tail.md)\n## Example Only\n";
  const fenced = new Map(files);
  fenced.set("docs/architecture.md", withExamples);
  fenced.set("README.md", fenced.get("README.md") + "[real](docs/architecture.md#real-heading)\n");
  assert.deepEqual(check({ ...fixture, read: file => fenced.get(file) }), []);
  assert.ok(!headings(withExamples).has("example-only"));
  assert.deepEqual(check(fixture), []);
  files.set("README.md", files.get("README.md") + [
    '[double](docs/architecture.md#architecture "Architecture (operator guide)")',
    "[single](docs/architecture.md#architecture 'Architecture guide')",
    "[paren](docs/architecture.md#architecture (Architecture guide))",
    '[escaped delimiter](docs/architecture.md#architecture "A \\"quoted\\" title")',
  ].join("\n") + "\n");
  assert.deepEqual(check(fixture), []);
  const titledReadme = files.get("README.md");
  files.set("README.md", titledReadme +
    '[missing titled](docs/not-here.md "Missing page")\n' +
    "[wrong titled heading](docs/architecture.md#not-here 'Missing heading')\n" +
    "[outside titled](../elsewhere.md (Outside guide))\n");
  assert.deepEqual(check(fixture), [
    "README.md: missing link target docs/not-here.md",
    "README.md: missing Markdown heading docs/architecture.md#not-here",
    "README.md: link leaves the repository ../elsewhere.md",
  ]);
  files.set("README.md", titledReadme + "npm run missing\npwsh -File ./tool/dev-console.ps1 retired\n[bad](docs/missing.md)\n[out](../outside.md)\n");
  files.set("docs/architecture.md", files.get("docs/architecture.md") + "[bad](../README.md#missing)\n[not generated](#setup-3)\n");
  assert.deepEqual(check(fixture), [
    "README.md: missing npm script missing",
    "README.md: unknown dev-console command retired",
    "README.md: missing link target docs/missing.md",
    "README.md: link leaves the repository ../outside.md",
    "docs/architecture.md: missing Markdown heading ../README.md#missing",
    "docs/architecture.md: missing Markdown heading #setup-3",
  ]);
}

selfTest();
const root = realpathSync(fileURLToPath(new URL("../", import.meta.url)));
function localPath(file) {
  const candidate = join(root, ...file.split("/"));
  if (!existsSync(candidate)) return null;
  const target = realpathSync(candidate);
  const within = relative(root, target);
  return within === ".." || within.startsWith(".." + sep) || isAbsolute(within) ? null : target;
}
const read = (file) => readFileSync(localPath(file), "utf8").replace(/\r\n/g, "\n");
const powershellCommands = devConsoleCommands(read("tool/dev-console.ps1"));
assert.ok(powershellCommands.size > 0, "Cannot read the dev-console PowerShell command list");
const problems = check({ read, exists: (file) => localPath(file) !== null,
  scripts: JSON.parse(read("package.json")).scripts, powershellCommands });
if (problems.length) {
  for (const problem of problems) console.error(problem);
  process.exitCode = 1;
} else {
  console.log("PUBLIC_DOC_DRIFT_CHECK_PASS (links, npm scripts, Windows operator examples; 9 negative fixtures)");
}
