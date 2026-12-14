// Explicit isolated page capture only. Native GUI, unbound discovery, and
// all interaction capabilities keep their existing admission requirements.
export function isIsolatedPageScreenshot(name: string, input: Record<string, unknown>, platform: string, port: number, sharedLease: boolean): boolean {
  return platform === "linux" && port === 9223 && sharedLease &&
    name === "read_.web.page.capture" && input.browserSession === "isolated" &&
    input.screenshot === true && typeof input.targetId === "string" &&
    /^[A-Fa-f0-9]{32}$/.test(input.targetId) &&
    input.actionEvidenceId === undefined && input.workflowFence === undefined && input.workflowControl === undefined;
}

type ScreenshotProof = {
  ok: boolean; cdp_ready?: boolean;
  evidence: {
    endpoint: string; runtimeOwner: string; targetId: string | null;
    browserInstance: string | null; browserPid: number | null;
    processStartedAt: string | null; profile: string | null;
    verificationStage?: string; verifiedAt: string | null;
  };
};
export function hasIsolatedCdpProof(proof: ScreenshotProof, target: unknown): boolean {
  const e = proof.evidence;
  return proof.ok && proof.cdp_ready === true &&
    e.runtimeOwner === "console-mcp" && e.endpoint === "http://127.0.0.1:9223" &&
    e.targetId === target && typeof target === "string" && /^[A-Fa-f0-9]{32}$/.test(target) &&
    typeof e.browserInstance === "string" && /^\/devtools\/browser\/[a-f0-9-]+$/i.test(e.browserInstance) &&
    typeof e.browserPid === "number" && Number.isSafeInteger(e.browserPid) && e.browserPid > 1 &&
    typeof e.processStartedAt === "string" && /^\d+$/.test(e.processStartedAt) &&
    e.profile === "/var/lib/console-mcp-browser/edge-profile" &&
    e.verificationStage === "ISOLATED_CDP_SOCKET_VERIFIED" && Boolean(e.verifiedAt);
}

 // Compatibility: screenshot and exact DOM use the same strict process proof.
 export const hasIsolatedScreenshotProof = hasIsolatedCdpProof;

 export function isIsolatedDomRead(name: string, input: Record<string, unknown>, platform: string, port: number, sharedLease: boolean): boolean {
   return platform === "linux" && port === 9223 && sharedLease &&
     name === "read_.web.page.capture.dom" &&
     (input.browserSession === undefined || input.browserSession === "isolated") &&
     input.screenshot !== true && typeof input.targetId === "string" &&
     /^[A-Fa-f0-9]{32}$/.test(input.targetId) &&
     input.actionEvidenceId === undefined && input.workflowFence === undefined && input.workflowControl === undefined;
 }
