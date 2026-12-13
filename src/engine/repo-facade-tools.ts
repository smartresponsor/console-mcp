import type { CanonicalToolRegistry, ConsumerToolProjection } from "./canonical-tool-registry.js";

/** One facade identity, independent of authorization profile and route. */
export const GIT_FACADE_IDENTITY = { name: "git-facade", title: "Git Facade" } as const;

export const GIT_FACADE_TOOL_NAMES = [
  "write.git.merge.reviewed",
  "write.git.archive.ref.push",
  "write.git.push.current.branch",
  "write.git.branch.push",
  "write.git.safe.directory.add",
  "write.git.worktree.create",
  "read_.git.worktree.list",
  "write.git.worktree.remove",
] as const;

/** Fail-closed projection of the canonical repository Git capabilities. */
export const GIT_FACADE_OWNER_TOOL_NAMES = [
  "read_.git.inspect",
  "read_.git.compare",
  "write.git.fetch",
  "write.git.fast.forward",
  "read_.git.branch.status",
  "read_.git.diff",
  "read_.git.diff.stat",
  "read_.git.file.log",
  "read_.git.file.show",
  "read_.git.grep",
  "read_.git.reflog.search",
  "read_.git.remote.summary",
  "read_.git.sync.plan",
  "read_.git.worktree.list",
  "read_.repo.workspace.status",
  "write.git.archive.ref.push",
  "write.git.branch.create",
  "write.git.branch.push",
  "write.git.branch.switch",
  "write.git.checkout.file",
  "write.git.commit.signed",

  "write.git.init",
  "write.git.merge.reviewed",
  "write.git.pull.ff.only",

  "write.git.push.current.branch",
  "write.git.push.current.set.upstream",
  "write.git.rebase",
  "write.git.remote.add",
  "write.git.safe.directory.add",
  "write.git.stage",
  "write.git.untrack",
  "write.git.worktree.create",
  "write.git.worktree.remove",
  "write.repo.file.replace.text",
  "write.repo.patch.apply",
  "write.repo.path.move",
  "write.repo.workspace.create",
  "write.repo.documentating.site.build",
  "write.repo.documentating.site.publish",
] as const;

/** Exclude owner capabilities from every ordinary consumer, not just ChatGPT.
 * Canonical admission remains unchanged; no implicit bearer-to-OAuth delegation. */
export function excludeGitFacadeOwnerTools(registry: CanonicalToolRegistry, projection: ConsumerToolProjection): ConsumerToolProjection {
  const owned = new Set<string>(GIT_FACADE_OWNER_TOOL_NAMES);
  return registry.forConsumerIncluding(projection.consumer, new Set([...projection.toolNames].filter(n => !owned.has(n))));
}

export function gitFacadeOwnerToolNames(
  canonicalNames: ReadonlySet<string>,
  admittedChatGptNames: ReadonlySet<string>,
  includeDocumentatingReview = false,
): ReadonlySet<string> {
  const names = GIT_FACADE_OWNER_TOOL_NAMES.filter(name => includeDocumentatingReview || !name.startsWith("write.repo.documentating.site."));
  const missing = names.filter(
    (name) => !canonicalNames.has(name) || !admittedChatGptNames.has(name),
  );
  if (missing.length > 0) {
    throw new Error(`Git Facade cannot publish unregistered or unadmitted tools: ${missing.join(", ")}`);
  }
  return new Set(names);
}

export function gitFacadeToolNames(
  canonicalNames: ReadonlySet<string>,
  admittedChatGptNames: ReadonlySet<string>,
): ReadonlySet<string> {
  const missing = GIT_FACADE_TOOL_NAMES.filter(
    (name) => !canonicalNames.has(name) || !admittedChatGptNames.has(name),
  );
  if (missing.length > 0) {
    throw new Error(`Git Facade cannot publish unregistered or unadmitted tools: ${missing.join(", ")}`);
  }
  return new Set(GIT_FACADE_TOOL_NAMES);
}
