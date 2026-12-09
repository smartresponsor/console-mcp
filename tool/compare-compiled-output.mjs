import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, readdir, realpath } from "node:fs/promises";
import path from "node:path";

async function buildStat(location) {
  try {
    return await lstat(location);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

async function checkedRoot(argument, label) {
  if (argument === "") throw new Error(label + " input path must not be empty.");
  const location = path.resolve(argument);
  if (!(await buildStat(location))?.isDirectory()) {
    throw new Error(label + " must be a real build directory: " + location);
  }
  if (!(await buildStat(path.join(location, "index.js")))?.isFile()) {
    throw new Error(label + " has no regular index.js; run the build first: " + location);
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
        const hash = createHash("sha256");
        let size = 0;
        for await (const chunk of createReadStream(location)) {
          size += chunk.length;
          hash.update(chunk);
        }
        files.set(relative, { size, sha256: hash.digest("hex") });
      } else {
        throw new Error("Unsupported build entry: " + JSON.stringify(relative));
      }
    }
  }
  await visit(root);
  return files;
}

function containsRoot(parent, child) {
  const relative = path.relative(parent, child);
  return relative === "" || (!path.isAbsolute(relative) &&
    relative !== ".." && !relative.startsWith(".." + path.sep));
}

async function main(args) {
  if (args.length !== 2) throw new Error("Usage: node tool/compare-compiled-output.mjs <first-dist> <second-dist>");
  const leftRoot = await checkedRoot(args[0], "First input");
  const rightRoot = await checkedRoot(args[1], "Second input");
  if (leftRoot === rightRoot) throw new Error("Supply two distinct build directories.");
  if (containsRoot(leftRoot, rightRoot) || containsRoot(rightRoot, leftRoot)) {
    throw new Error("The two build directories must not overlap.");
  }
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
