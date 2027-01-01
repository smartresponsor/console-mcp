import { desktopSite } from "../Policy/LinuxSiteConfig.js";
import { inspectVisibleTarget } from "../service/visible-browser-session.js";
const site=desktopSite();
const targetId = process.argv[2];
const background = process.argv[3] === "background";
if (!/^[A-Fa-f0-9]{32}$/.test(targetId ?? "") || (!site || process.getuid?.() !== site.ownerUid || process.geteuid?.() !== site.ownerUid)) process.exit(64);
console.log(JSON.stringify(await inspectVisibleTarget({ port: 9224, targetId, background, capability: "native-gui" })));
