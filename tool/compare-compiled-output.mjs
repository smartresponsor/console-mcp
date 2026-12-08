import { createHash } from "node:crypto";
import { lstat, readFile, readdir, realpath } from "node:fs/promises";
import path from "node:path";

async function checkedRoot(argument) {
  const location = path.resolve(argument);
  if (!(await lstat(location)).isDirectory() || !(await lstat(path.join(location, "index.js"))).isFile()) {
    throw new Error("Each input must be a real build directory containing a regular index.js.");
  }
  return realpath(location);
}

async function inventory(root) {
  const files = new Map();
  async function visit(directory, prefix = "") {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const relative = prefix + entry.name;
      const location = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        await visit(location, relative + "/");
      } else if (entry.isFile()) {
        const bytes = await readFile(location);
        files.set(relative, { size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") });
      } else {
        throw new Error("Unsupported build entry: " + JSON.stringify(relative));
      }
    }
  }
  await visit(root);
  return files;
}

async function main(args) {
  if (args.length !== 2) throw new Error("Usage: node tool/compare-compiled-output.mjs <first-dist> <second-dist>");
  const [leftRoot, rightRoot] = await Promise.all(args.map(checkedRoot));
  if (leftRoot === rightRoot) throw new Error("Supply two distinct build directories.");
  const [left, right] = await Promise.all([inventory(leftRoot), inventory(rightRoot)]);
  const paths = [...new Set([...left.keys(), ...right.keys()])].sort();
  const differences = [];
  for (const name of paths) {
    const a = left.get(name);
    const b = right.get(name);
    if (!a) differences.push({ path: name, difference: "only_second" });
    else if (!b) differences.push({ path: name, difference: "only_first" });
    else if (a.size !== b.size || a.sha256 !== b.sha256) differences.push({ path: name, difference: "different_bytes" });
  }
  if (differences.length) {
    console.log(JSON.stringify({ ok: false, scope: "compiled_file_bytes", differences }));
    process.exitCode = 1;
    return;
  }
  const manifest = paths.map((name) => ({ path: name, ...left.get(name) }));
  const manifestSha256 = createHash("sha256").update(JSON.stringify(manifest)).digest("hex");
  console.log(JSON.stringify({ ok: true, scope: "compiled_file_bytes", files: manifest.length, manifestSha256 }));
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 2;
}
