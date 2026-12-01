import { revisionError } from './revision-contract.js';

// Never accept generic "OK", "Continue", "Save", or a caller-supplied selector.
const rejectLabel = /^(?:reject all(?: cookies)?|reject optional cookies|decline optional cookies|only necessary cookies|necessary cookies only|use necessary cookies only|allow essential cookies only|essential cookies only)$/i;
const containerSelector = '[role="dialog"],[aria-modal="true"],dialog[open],[id*="cookie" i],[class*="cookie" i],[id*="consent" i],[class*="consent" i]';

export function assertCookieAuthorization(body) {
  if (body?.approved !== true || body?.cookieConsentAction !== 'reject_optional'
      || typeof body.expectedTargetId !== 'string' || !/^[a-f0-9]{32}$/i.test(body.expectedTargetId)
      || ![body.expectedPageRevision, body.expectedFormRevision].every(v => typeof v === 'string' && /^[a-f0-9]{64}$/i.test(v))
      || typeof body.expectedUrl !== 'string' || !/^https?:\/\//i.test(body.expectedUrl)
      || body.selector !== undefined || body.text !== undefined || body.nth !== undefined) {
    throw revisionError('WEB_APPROVAL_REQUIRED', 'Explicit optional-cookie rejection must be bound to the exact URL, target and current revisions; arbitrary click inputs are prohibited.');
  }
}

function inspectControl(node, contextSelector) {
  const normalize = v => String(v || '').replace(/\s+/g, ' ').trim();
  const context = node.parentElement?.closest(contextSelector);
  const visible = el => {
    if (!el?.isConnected) return false;
    const s = getComputedStyle(el), r = el.getBoundingClientRect();
    return s.display !== 'none' && s.visibility === 'visible' && r.width > 0 && r.height > 0;
  };
  return {
    nativeButton: node.tagName === 'BUTTON' && !node.form,
    enabled: !node.disabled && node.getAttribute('aria-disabled') !== 'true',
    visible: visible(node) && visible(context),
    label: normalize(node.innerText),
    ariaLabel: normalize(node.getAttribute('aria-label')),
    context: normalize(context?.innerText).slice(0, 4000),
    contextSafe: !!context && context !== document.body && context !== document.documentElement
      && !context.querySelector('input[type="password"],iframe,form,[data-sitekey]'),
  };
}

function permitted(info) {
  return info.nativeButton && info.enabled && info.visible && info.contextSafe
    && rejectLabel.test(info.label) && (!info.ariaLabel || rejectLabel.test(info.ariaLabel))
    && /\b(cookies?|tracking consent)\b/i.test(info.context)
    && /\b(optional|non-essential|necessary|essential|analytics|advertising|personalization|tracking)\b/i.test(info.context);
}

export async function bindCookieRejectControl(target) {
  const locator = target.getByRole('button', { name: rejectLabel });
  if (await locator.count() !== 1) throw revisionError('WEB_COOKIE_ACTION_REQUIRED', 'No unique explicitly labelled optional-cookie rejection control.');
  const handle = await locator.elementHandle({ timeout: 2000 });
  if (!handle) throw revisionError('WEB_COOKIE_ACTION_REQUIRED', 'Cookie control is no longer available.');
  let container;
  try {
    const info = await handle.evaluate(inspectControl, containerSelector);
    if (!permitted(info)) throw revisionError('WEB_COOKIE_ACTION_REQUIRED', 'Cookie rejection control is not safely identified.');
    const js = await handle.evaluateHandle((node, selector) => node.parentElement?.closest(selector), containerSelector);
    container = js.asElement();
    if (!container) { await js.dispose(); throw revisionError('WEB_COOKIE_ACTION_REQUIRED', 'Cookie dialog is unavailable.'); }
    return {
      label: info.label,
      async revalidate() {
        if (await locator.count() !== 1 || !await handle.evaluate((node, selector) => node.isConnected && !!node.parentElement?.closest(selector), containerSelector)
            || !await container.evaluate((node, control) => node.isConnected && node.contains(control), handle)) {
          throw revisionError('WEB_COOKIE_ACTION_REQUIRED', 'Cookie control changed before action.');
        }
        const fresh = await handle.evaluate(inspectControl, containerSelector);
        if (!permitted(fresh) || fresh.label !== info.label || fresh.ariaLabel !== info.ariaLabel || fresh.context !== info.context)
          throw revisionError('WEB_COOKIE_ACTION_REQUIRED', 'Cookie context changed before action.');
      },
      async click() { await handle.click({ timeout: 3000 }); },
      async verifyDismissed() { await container.waitForElementState('hidden', { timeout: 4000 }); },
      async dispose() { await container.dispose().catch(() => {}); await handle.dispose().catch(() => {}); },
    };
  } catch (error) {
    await container?.dispose().catch(() => {});
    await handle.dispose().catch(() => {});
    throw error;
  }
}
