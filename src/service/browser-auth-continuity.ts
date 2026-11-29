import {sameCdpRuntime,sameVisibleRuntime,type VisibleSessionResult} from "./visible-browser-session.js";
export function assessBrowserAuthContinuity(before:VisibleSessionResult,after:VisibleSessionResult){
  const same=before.ok&&after.ok&&before.evidence.targetId!==null&&before.evidence.targetId===after.evidence.targetId&&
    (before.capability==="cdp"&&after.capability==="cdp"?sameCdpRuntime(before.evidence,after.evidence):sameVisibleRuntime(before.evidence,after.evidence));
  const status=!same?"WEB_AUTH_SESSION_IDENTITY_CHANGED":
    after.page_authentication_observation==="LOGIN_UI_PRESENT"?"WEB_AUTH_LOGIN_REQUIRED":
    after.page_authentication_observation==="MFA_UI_PRESENT"?"WEB_AUTH_MFA_REQUIRED":
    after.page_authentication_observation==="CAPTCHA_UI_PRESENT"?"WEB_AUTH_CAPTCHA_REQUIRED":"WEB_AUTH_CONTINUITY_UNKNOWN";
  return {status,authenticated:false,automatic_retry_allowed:false};
}
