import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const [root, ...rest] = process.argv.slice(2);
if (rest.length || ![".", "playwright-worker"].includes(root)) {
  console.error("Usage: node tool/inventory-node-notices.mjs <.|playwright-worker>");
  process.exit(2);
}

const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));
const lock = readJson(join(root, "package-lock.json"));
const report = { root, installed: 0, licenseCounts: {}, missingRequiredPackages: [], invalidPackageMetadata: [], missingLicenseFiles: [], standaloneNotices: [], missingLicenseMetadata: [], metadataMismatches: [] };
const counts = new Map();
for (const [relative, locked] of Object.entries(lock.packages ?? {})) {
  if (!relative || locked.dev) continue;
  const segments = relative.split("/");
  if (segments[0] !== "node_modules" || segments.some((part) => !part || part === "." || part === ".." || /[\\:]/.test(part))) {
    throw new Error("Invalid package path in lockfile.");
  }
  const location = join(root, ...segments);
  let observed;
  try {
    observed = readJson(join(location, "package.json"));
  } catch (error) {
    if (error instanceof SyntaxError) {
      report.invalidPackageMetadata.push({ path: relative, version: locked.version ?? null });
      continue;
    }
    if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
    if (!locked.optional) report.missingRequiredPackages.push({ path: relative, version: locked.version ?? null });
    continue;
  }
  if (observed === null || typeof observed !== "object" || Array.isArray(observed)) {
    report.invalidPackageMetadata.push({ path: relative, version: locked.version ?? null });
    continue;
  }
  report.installed++;
  const identity = { name: observed.name, version: observed.version };
  const declared = typeof observed.license === "string" && observed.license.trim().length > 0;
  const license = declared ? observed.license : "(missing)";
  if (!declared) report.missingLicenseMetadata.push(identity);
  counts.set(license, (counts.get(license) ?? 0) + 1);
  // npm stores alias target names explicitly; otherwise use the installed slot name.
  const expectedName = locked.name ?? segments.slice(segments.lastIndexOf("node_modules") + 1).join("/");
  if (observed.name !== expectedName || observed.version !== locked.version || observed.license !== locked.license) {
    report.metadataMismatches.push({ ...identity, expectedName });
  }
  const filenames = readdirSync(location);
  const hasLicenseFile = filenames.some((name) =>
    /^(licen[cs]e|copying)([.-].+)?$/i.test(name) && lstatSync(join(location, name)).isFile());
  if (!hasLicenseFile) report.missingLicenseFiles.push(identity);
  // Record notice candidates separately; a filename cannot substitute for license text.
  const files = filenames.filter((name) =>
    /^notice([.-].+)?$/i.test(name) && lstatSync(join(location, name)).isFile()).sort();
  if (files.length) report.standaloneNotices.push({ ...identity, path: relative, files });
}
if (!report.installed && !report.missingRequiredPackages.length && !report.invalidPackageMetadata.length) throw new Error("No installed production dependencies were found.");
report.licenseCounts = Object.fromEntries([...counts.entries()].sort());
console.log(JSON.stringify(report, null, 2));
if (report.missingRequiredPackages.length || report.invalidPackageMetadata.length || report.missingLicenseFiles.length || report.missingLicenseMetadata.length || report.metadataMismatches.length) process.exitCode = 1;
