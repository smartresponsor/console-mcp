import type { ScreenshotBudget } from "./chat-prompt-screenshot-target.js";
const deadlineError = () => new Error("CHAT_PROMPT_SCREENSHOT_DEADLINE_EXCEEDED");

// Only read-only probes may be raced against the deadline. A late probe cannot
// authorize a capture; its result is ignored. Never use for CDP mutations,
// lease acquisition, or release: those require actual cleanup.
export async function observeWithinScreenshotBudget<T>(
  budget: ScreenshotBudget, cleanup: boolean, observe: () => Promise<T>,
): Promise<T> {
  const remaining = budget(cleanup);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(deadlineError()), remaining);
    });
    const value = await Promise.race([Promise.resolve().then(observe), timeout]);
    budget(cleanup);
    return value;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
