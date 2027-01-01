import assert from "node:assert/strict";
import { inspectDesktopSessionAgent } from "../dist/service/desktop-session-client.js";

import { desktopSite } from "../dist/Policy/LinuxSiteConfig.js";
const site=desktopSite();
assert.equal((await inspectDesktopSessionAgent(0)).status, site?"DESKTOP_AGENT_INVALID_UID":"DESKTOP_AGENT_NOT_CONFIGURED");
assert.equal((await inspectDesktopSessionAgent(site?.ownerUid??2001, 0)).status, site?"DESKTOP_AGENT_INVALID_TIMEOUT":"DESKTOP_AGENT_NOT_CONFIGURED");
assert.equal((await inspectDesktopSessionAgent(site?.ownerUid??2001, 500)).userInteractionReady, false);

// Transport failure must never assert desktop readiness or a visible window.
const unavailable = await inspectDesktopSessionAgent(2147483647, 200);
assert.equal(unavailable.ok, false);
assert.equal(unavailable.visibilityVerified, false);
assert.equal(unavailable.userInteractionReady, false);
console.log("DESKTOP_SESSION_CLIENT_REGRESSION_GREEN");
