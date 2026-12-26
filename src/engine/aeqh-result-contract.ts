/** Stable envelope for existing Console results. Does not execute a command. */

export const AEQH_RESULT_SCHEMA = "aeqh.result/v1" as const;

export const EXIT_CATEGORIES = {
  succeeded: 0,
  failed: 1,
  rejected: 2,
  held: 3,
  missing: 4,
} as const;

export type AeqhExitCategory = keyof typeof EXIT_CATEGORIES;

const STATUS_CATEGORY: Readonly<Record<string, AeqhExitCategory>> = {
  ENGINE_EXECUTION_BUDGET_INVALID: "rejected",
  ENGINE_MAINTENANCE_REPLAY_HOLD: "held",
  ENGINE_READ_ONLY_BASELINE_UNAVAILABLE: "held",
  LEGACY_ORCHESTRATION_RETIRED_OR_INVALID: "held",
  GIT_OWNER_SITE_PROFILE_INVALID: "rejected",
  GIT_OWNER_PATH_UNSAFE: "rejected",
  GIT_NATIVE_SUBCOMMAND_REQUIRED: "rejected",
  GIT_PERSISTENT_TRUST_DISABLED: "rejected",
  GIT_OWNER_ROUTE_REQUIRED: "held",
  GIT_OWNER_EXECUTION_REQUIRED: "held",
  GIT_OWNER_MIGRATION_REQUIRED: "held",
  GIT_NAMESPACE_PROTECTION_REQUIRED: "held",
  GIT_METADATA_PRIVATE_REQUIRED: "held",
  GIT_PRIVATE_DIRECTORY_POSTCONDITION: "failed",
  task_not_found: "missing",
};

function stableStatus(result: Record<string, unknown>): string {
  if (typeof result.status === "string" && result.status.length > 0) return result.status;
  if (typeof result.error === "string" && result.error.length > 0) return result.error;
  return result.ok === true ? "OK" : "FAILED";
}

export function normalizeAeqhResult(
  result: Record<string, unknown>,
  resultRef: string | null = null,
): Record<string, unknown> {
  if (
    result.schema === AEQH_RESULT_SCHEMA
    && typeof result.exit_category === "string"
    && Object.hasOwn(EXIT_CATEGORIES, result.exit_category)
  ) {
    return { ...result };
  }
  const status = stableStatus(result);
  const category = STATUS_CATEGORY[status] ?? (result.ok === true ? "succeeded" : "failed");
  const stableId = /^[A-Za-z0-9_.-]+$/.test(status) ? status : "UNCLASSIFIED";
  return {
    ...result,
    schema: AEQH_RESULT_SCHEMA,
    stable_id: stableId,
    exit_category: category,
    exit_code: EXIT_CATEGORIES[category],
    result_ref: resultRef,
  };
}
