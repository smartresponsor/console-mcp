import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { VisibleSessionEvidence } from "../service/visible-browser-session.js";
import type { SharedMessageEvidence } from "./chat-prompt-screenshot.js";

type Rpc = {
  call(method: string, params?: Record<string, unknown>, sessionId?: string): Promise<any>;
  close(): void;
};

// One monotonic deadline begins before screenshot admission. Only cleanup and
// final read-only verification may consume the separate reserve.
export type ScreenshotBudget = (cleanup?: boolean) => number;
const deadlineError = () => new Error("CHAT_PROMPT_SCREENSHOT_DEADLINE_EXCEEDED");
export function createChatPromptScreenshotBudget(now = () => performance.now()): ScreenshotBudget {
  const start = now();
  return (cleanup = false) => {
    const remaining = Math.floor(start + 45_000 + (cleanup ? 15_000 : 0) - now());
    if (!Number.isFinite(remaining) || remaining <= 0) throw deadlineError();
    return remaining;
  };
}

// Only owned-context disposal and its verification use the cleanup reserve.
const cleanupCommand = (method: string) =>
  method === "Target.disposeBrowserContext" || method === "Target.getBrowserContexts";
type Budget = ScreenshotBudget;

// One persistent connection is necessary for session-scoped emulation.
function connectBrowser(anchor: VisibleSessionEvidence, budget: Budget, cleanup = false): Rpc {
  if (anchor.endpoint !== "http://127.0.0.1:9223" || !anchor.browserInstance ||
      !/^\/devtools\/browser\/[a-f0-9-]+$/i.test(anchor.browserInstance))
    throw new Error("CHAT_PROMPT_SCREENSHOT_BROWSER_IDENTITY_INVALID");
  const connectTimeout = Math.min(3000, budget(cleanup));
  const socket = new WebSocket("ws://127.0.0.1:9223" + anchor.browserInstance);
  let id = 0;
  let closed = false;
  const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  let rejectOpen: (e: Error) => void = () => {};
  const ready = new Promise<void>((resolve, reject) => {
    rejectOpen = reject;
    const timer = setTimeout(() => reject(new Error("CHAT_PROMPT_SCREENSHOT_CDP_CONNECT_TIMEOUT")), connectTimeout);
    socket.addEventListener("open", () => { clearTimeout(timer); resolve(); }, { once: true });
    socket.addEventListener("error", () => { clearTimeout(timer); reject(new Error("CHAT_PROMPT_SCREENSHOT_CDP_CONNECT_FAILED")); }, { once: true });
    socket.addEventListener("close", () => { clearTimeout(timer); reject(new Error("CHAT_PROMPT_SCREENSHOT_CDP_CLOSED")); }, { once: true });
  });
  // Construction can fail before the first command awaits the connection.
  void ready.catch(() => {});
  const stop = () => {
    closed = true;
    const error = new Error("CHAT_PROMPT_SCREENSHOT_CDP_CLOSED");
    rejectOpen(error);
    for (const item of pending.values()) { clearTimeout(item.timer); item.reject(error); }
    pending.clear();
  };
  socket.addEventListener("close", stop);
  socket.addEventListener("error", stop);
  socket.addEventListener("message", event => {
    try {
      const raw = String(event.data);
      if (raw.length > 13 * 1024 * 1024) { socket.close(); stop(); return; }
      const message = JSON.parse(raw);
      const item = pending.get(message.id);
      if (!item) return;
      pending.delete(message.id); clearTimeout(item.timer);
      if (message.error) item.reject(new Error("CHAT_PROMPT_SCREENSHOT_CDP_COMMAND_FAILED"));
      else item.resolve(message.result);
    } catch { socket.close(); stop(); }
  });
  return {
    async call(method, params = {}, sessionId) {
      await ready;
      if (closed) throw new Error("CHAT_PROMPT_SCREENSHOT_CDP_CLOSED");
      const timeout = Math.min(10000, budget(cleanupCommand(method)));
      const current = ++id;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { pending.delete(current); reject(new Error("CHAT_PROMPT_SCREENSHOT_CDP_TIMEOUT")); }, timeout);
        pending.set(current, { resolve, reject, timer });
        try { socket.send(JSON.stringify({ id: current, method, params, ...(sessionId ? { sessionId } : {}) })); }
        catch { clearTimeout(timer); pending.delete(current); reject(new Error("CHAT_PROMPT_SCREENSHOT_CDP_SEND_FAILED")); }
      });
    },
    close() { stop(); socket.close(); },
  };
}

// Candidate selector: must be confirmed by live shared-page acceptance.
// No last-answer fallback, no arbitrary selectors, no account/profile access.
const OBSERVE = `(() => {
  const nodes = [...document.querySelectorAll('main [data-message-author-role]')];
  const node = nodes.length === 1 ? nodes[0] : null;
  const role = node?.getAttribute('data-message-author-role');
  const rect = node?.getBoundingClientRect();
  const text = node?.innerText || '';
  const ready = document.readyState === 'complete' && (!document.fonts || document.fonts.status === 'loaded')
    && !!node && ['user','assistant'].includes(role) && text.trim().length > 0
    && [...node.querySelectorAll('img')].every(img => img.complete && img.naturalWidth > 0)
    && !document.querySelector('input[type=password]');
  return { url: location.href, ready, candidateCount: nodes.length, role,
    content: node?.outerHTML || '', bounds: rect ? { x: rect.x + scrollX, y: rect.y + scrollY,
    width: rect.width, height: rect.height } : null };
})()`;

export async function acquireChatPromptScreenshotTarget(
  anchor: VisibleSessionEvidence,
  verifyAnchor: (cleanup?: boolean) => Promise<void>,
  connect: (anchor: VisibleSessionEvidence, budget: Budget, cleanup?: boolean) => Rpc = connectBrowser,
  now: () => number = () => performance.now(),
  budget: ScreenshotBudget = createChatPromptScreenshotBudget(now),
) {
  const verifyWithinBudget = async (cleanup = false) => {
    budget(cleanup);
    await verifyAnchor(cleanup);
    budget(cleanup);
  };
  await verifyWithinBudget();
  const rpc = connect(anchor, budget);
  const call = async (method: string, params?: Record<string, unknown>, session?: string) => {
    budget(cleanupCommand(method));
    return rpc.call(method, params, session);
  };
  let contextId: string | undefined;
  let createIssued = false;
  let targetId: string | undefined;
  let sessionId: string | undefined;
  let fingerprint: string | undefined;
  let disposed = false;
  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    try {
      if (contextId) {
        // Dispose only the context issued to this exact browser WebSocket,
        // even if the separate anchor proof was lost during the operation.
        try {
          await call("Target.disposeBrowserContext", { browserContextId: contextId });
          const remaining = await call("Target.getBrowserContexts");
          if (!Array.isArray(remaining?.browserContextIds) || remaining.browserContextIds.includes(contextId))
            throw new Error("CHAT_PROMPT_SCREENSHOT_DISPOSAL_UNVERIFIED");
        } catch (error) {
          // The original connection may have disappeared, and disposeOnDetach
          // is only a fallback. Witness the same browser before reconnecting.
          // Never infer ownership from a context-list difference.
          rpc.close();
          try {
            await verifyWithinBudget(true);
            const witness = connect(anchor, budget, true);
            try {
              budget(true);
              const list = await witness.call("Target.getBrowserContexts");
              if (!Array.isArray(list?.browserContextIds)) throw new Error("invalid context inventory");
              if (list.browserContextIds.includes(contextId)) {
                budget(true);
                await witness.call("Target.disposeBrowserContext", { browserContextId: contextId });
              }
              budget(true);
              const remaining = await witness.call("Target.getBrowserContexts");
              if (!Array.isArray(remaining?.browserContextIds) || remaining.browserContextIds.includes(contextId))
                throw new Error("context remains");
              await verifyWithinBudget(true);
            } finally { witness.close(); }
          } catch { throw new Error("CHAT_PROMPT_SCREENSHOT_DISPOSAL_UNVERIFIED", { cause: error }); }
          // Even successful recovery does not authorize image publication.
          throw new Error("CHAT_PROMPT_SCREENSHOT_DISCONNECT_RECOVERED", { cause: error });
        }
        await verifyWithinBudget(true);
      } else if (createIssued) {
        // A create command without a receipt has an unknown outcome. Do not
        // dispose arbitrary contexts or assert that detach has cleaned it.
        throw new Error("CHAT_PROMPT_SCREENSHOT_CONTEXT_CREATION_UNVERIFIED");
      }
    } finally { rpc.close(); }
  };
  const verify = async () => {
    if (disposed || !contextId || !targetId || !sessionId) throw new Error("CHAT_PROMPT_SCREENSHOT_TARGET_UNBOUND");
    await verifyWithinBudget();
    const result = await call("Target.getTargetInfo", { targetId });
    const info = result?.targetInfo;
    if (info?.targetId !== targetId || info?.browserContextId !== contextId || info?.type !== "page")
      throw new Error("CHAT_PROMPT_SCREENSHOT_TARGET_CHANGED");
  };
  try {
    // An anonymous context prevents capture from accessing existing private tabs.
    // disposeOnDetach is a cleanup fallback if the transport disappears.
    budget();
    createIssued = true;
    const context = await call("Target.createBrowserContext", { disposeOnDetach: true });
    if (typeof context?.browserContextId !== "string" || !context.browserContextId)
      throw new Error("CHAT_PROMPT_SCREENSHOT_CONTEXT_UNAVAILABLE");
    contextId = context.browserContextId;
    const target = await call("Target.createTarget", { url: "about:blank", browserContextId: contextId, background: true });
    if (typeof target?.targetId !== "string" || !/^[a-f0-9]{32}$/i.test(target.targetId))
      throw new Error("CHAT_PROMPT_SCREENSHOT_TARGET_UNAVAILABLE");
    targetId = target.targetId;
    const attached = await call("Target.attachToTarget", { targetId, flatten: true });
    if (typeof attached?.sessionId !== "string" || !attached.sessionId)
      throw new Error("CHAT_PROMPT_SCREENSHOT_SESSION_UNAVAILABLE");
    sessionId = attached.sessionId;
    await verify();
    return {
      verify,
      async call(method: string, params: Record<string, unknown>) {
        if (disposed || !sessionId) throw new Error("CHAT_PROMPT_SCREENSHOT_TARGET_UNBOUND");
        // This internal session is used only by the fixed screenshot executor.
        return call(method, params, sessionId);
      },
      async observeSharedMessage(expectedUrl: string): Promise<SharedMessageEvidence> {
        let previous: string | undefined;
        for (let i = 0; i < 20; i++) {
          const result = await call("Runtime.evaluate", { expression: OBSERVE, returnByValue: true }, sessionId);
          const value = result?.result?.value;
          if (value?.url && value.url !== expectedUrl && value.url !== "about:blank")
            throw new Error("CHAT_PROMPT_SCREENSHOT_TARGET_UNVERIFIED");
          if (value?.url === expectedUrl && value.ready === true && value.candidateCount === 1 &&
              !["user", "assistant"].includes(value.role))
            throw new Error("CHAT_PROMPT_SCREENSHOT_TARGET_UNVERIFIED");
          if (value?.url === expectedUrl && value.ready === true && value.candidateCount === 1 &&
              typeof value.content === "string" && value.content.length > 0 && value.content.length <= 2 * 1024 * 1024 && value.bounds) {
            const current = createHash("sha256").update(value.role).update(value.content).update(JSON.stringify(value.bounds)).digest("hex");
            if (previous === current) {
              if (fingerprint && fingerprint !== current) throw new Error("CHAT_PROMPT_SCREENSHOT_TARGET_CHANGED");
              fingerprint = current;
              return { url: value.url, ready: true, candidateCount: 1, exactSharedMessage: true, bounds: value.bounds };
            }
            previous = current;
          } else previous = undefined;
          await delay(Math.min(250, budget()));
        }
        throw new Error("CHAT_PROMPT_SCREENSHOT_TARGET_UNVERIFIED");
      },
      dispose,
    };
  } catch (error) {
    await dispose();
    throw error;
  }
}
