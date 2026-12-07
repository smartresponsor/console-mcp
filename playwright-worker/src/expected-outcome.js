import { sameActionIdentity } from './action-identity.js';

const normalize = value => value.replace(/\s+/g, ' ').trim();
function invalid(message) {
  const e = new Error(message); e.webStatus = 'WEB_EXPECTED_OUTCOME_INVALID'; return e;
}
function record(value) { return value && typeof value === 'object' && !Array.isArray(value); }
export function validateExpectedOutcome(value) {
  if (value === undefined) return null;
  if (!record(value) || Object.keys(value).some(k => !['url','element'].includes(k)) ||
      !record(value.element) || Object.keys(value.element).some(k => !['selector','text'].includes(k))) throw invalid('Expected outcome must specify an element selector and exact text.');
  const {selector,text} = value.element;
  if (typeof selector !== 'string' || !selector.trim() || selector.length > 500 ||
      typeof text !== 'string' || !normalize(text) || text.length > 500) throw invalid('Expected outcome selector/text must be bounded nonempty strings.');
  let url = null;
  if (value.url !== undefined) {
    if (typeof value.url !== 'string' || value.url.length > 2048) throw invalid('Expected outcome URL is invalid.');
    let u; try { u = new URL(value.url); } catch { throw invalid('Expected outcome URL is invalid.'); }
    if (!['http:','https:'].includes(u.protocol) || u.username || u.password) throw invalid('Expected outcome URL must be HTTP(S) without credentials.');
    url = u.href;
  }
  return {...(url===null?{}:{url}),element:{selector:selector.trim(),text:normalize(text)}};
}
export function submitReviewBinding(artifact, expected, submitControl = null) {
  return {reviewHash:artifact.reviewHash,browserSessionId:artifact.browserSessionId,expectedOutcome:expected,submitControl};
}
// All DOM inspection is read-only and done in one browser evaluation.
// Do not return observed text, form values or selectors in the evidence.
export async function observeExpectedOutcome(target, expected) {
  if (!expected) return null;
  return target.locator(expected.element.selector).evaluateAll((nodes, text) => {
    if (nodes.length !== 1) return {count:nodes.length,visible:false,textMatched:false};
    const node=nodes[0];
    // Layout boxes can still exist under opacity:0, including on an ancestor.
    // If the browser cannot establish paint visibility, do not confirm a save.
    const bounds=node.getBoundingClientRect();
    const visible=node.isConnected && bounds.width>0 && bounds.height>0 &&
      typeof node.checkVisibility==='function' &&
      node.checkVisibility({opacityProperty:true,visibilityProperty:true,contentVisibilityAuto:true});
    if (!visible) return {count:1,visible:false,textMatched:false};
    const raw=node.innerText;
    return {count:1,visible:true,textMatched:typeof raw==='string' && raw.replace(/\s+/g,' ').trim()===text};
  }, expected.element.text);
}
export function expectedMatches(expected, artifact) {
  const o=artifact?.expectedObservation;
  return Boolean(expected && (!expected.url || expected.url===artifact?.url) &&
    o?.count===1 && o.visible===true && o.textMatched===true);
}
export function assertFreshExpectation(expected, before) {
  if (!expected) return;
  const o=before?.expectedObservation;
  if (!o || !Number.isSafeInteger(o.count) || o.count<0 || o.count>1 || typeof o.visible!=='boolean' || typeof o.textMatched!=='boolean' || (o.textMatched && !o.visible) || (o.count===0 && (o.visible || o.textMatched)) || expectedMatches({element:expected.element},before)) {
    const e=new Error('Expected outcome must be uniquely observable and not already satisfied before mutation.');
    e.webStatus='WEB_EXPECTED_OUTCOME_NOT_FRESH'; throw e;
  }
}
export function expectedTransition(expected,before,after) {
  if (!sameActionIdentity(before,after)) return false;
  try { assertFreshExpectation(expected,before); } catch { return false; }
  return expectedMatches(expected,after);
}
