import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from '@playwright/test';
import { assertCookieAuthorization, bindCookieRejectControl } from '../src/cookie-consent.js';
import { classifyHumanBoundary } from '../src/human-boundary.js';

const approved = { approved: true, cookieConsentAction: 'reject_optional', expectedTargetId: 'A'.repeat(32),
  expectedPageRevision: 'b'.repeat(64), expectedFormRevision: 'c'.repeat(64), expectedUrl: 'https://example.invalid/fixture' };
test('cookie action requires explicit authorization, exact target URL and revisions; never generic click', () => {
  assert.doesNotThrow(() => assertCookieAuthorization(approved));
  for (const change of [{approved:false},{cookieConsentAction:'accept_all'},{expectedTargetId:undefined},
    {expectedUrl:undefined},{expectedPageRevision:undefined},{expectedFormRevision:undefined},
    {selector:'#accept'},{text:'Reject all'},{nth:0}]) {
    assert.throws(() => assertCookieAuthorization({...approved,...change}), {webStatus:'WEB_APPROVAL_REQUIRED'});
  }
});
test('consent detection preserves CAPTCHA and recognizes necessary-only prompt', () => {
  const consentText = 'We use optional cookies. Necessary cookies only';
  assert.equal(classifyHumanBoundary({text:consentText,consentText}).type,'consent_required');
  assert.equal(classifyHumanBoundary({text:'Verify you are human',consentText}).type,'captcha');
  assert.equal(classifyHumanBoundary({text:'Enter verification code',consentText}).type,'two_factor');
});
test('isolated browser: reject optional cookies exactly once, deny ambiguous or unrelated controls', {timeout:30000}, async t => {
  const channel = process.env.CONSOLE_WORKER_SMOKE_CHANNEL || 'msedge';
  assert.ok(['msedge','chromium'].includes(channel));
  const browser = await chromium.launch({channel,headless:true});
  t.after(() => browser.close());
  const page = await browser.newPage();
  const dialog = content => '<section id="cookie-banner" role="dialog"><p>Cookies: optional advertising and necessary cookies.</p>'+content+'</section>';
  await page.setContent(dialog('<button id="reject">Reject all cookies</button><button id="accept">Accept all</button>')+
    '<script>window.rejected=0;window.accepted=0;document.querySelector("#reject").onclick=()=>{window.rejected++;document.querySelector("#cookie-banner").remove()};document.querySelector("#accept").onclick=()=>window.accepted++;</script>');
  let control = await bindCookieRejectControl(page);
  try {
    await control.revalidate();
    await control.click();
    await control.verifyDismissed();
    assert.deepEqual(await page.evaluate(() => [window.rejected,window.accepted]), [1,0]);
  } finally { await control.dispose(); }
  await assert.rejects(bindCookieRejectControl(page), {webStatus:'WEB_COOKIE_ACTION_REQUIRED'});
  for (const html of [
    dialog('<button>Accept all</button>'),
    dialog('<button>Reject all</button><button>Reject optional cookies</button>'),
    '<section role="dialog">Reject a job application <button>Reject all</button></section>',
    dialog('<form><button>Reject all</button></form>'),
    dialog('<button disabled>Reject all</button>'),
    dialog('<button aria-label="Accept all">Reject all</button>'),
    dialog('<iframe></iframe><button>Reject all</button>'),
  ]) {
    await page.setContent(html);
    await assert.rejects(bindCookieRejectControl(page), {webStatus:'WEB_COOKIE_ACTION_REQUIRED'});
  }
  await page.setContent(dialog('<button id="reject">Necessary cookies only</button>'));
  control = await bindCookieRejectControl(page);
  try {
    await page.locator('#reject').evaluate(node => {node.textContent='Accept all'});
    await assert.rejects(control.revalidate(), {webStatus:'WEB_COOKIE_ACTION_REQUIRED'});
  } finally {await control.dispose();}
  await page.setContent(dialog('<button id="reject">Reject all</button>'));
  control=await bindCookieRejectControl(page);
  try {
    await page.locator('#reject').evaluate(node => node.replaceWith(node.cloneNode(true)));
    await assert.rejects(control.revalidate(), {webStatus:'WEB_COOKIE_ACTION_REQUIRED'});
  } finally {await control.dispose();}
});

// Exercise the real Console registration and HTTP bridge, without a sibling checkout.
test('Console routes only explicitly authorized consent to dedicated worker endpoint', async t => {
  const { mkdtemp, writeFile, rm } = await import('node:fs/promises');
  const { fileURLToPath } = await import('node:url');
  const { join } = await import('node:path');
  const { createServer } = await import('node:http');
  const { once } = await import('node:events');
  const { registerWebDomainBridgeTools, consoleWebDomainToolNames, resolvePairedWebDispatch } = await import('../../dist/tool/web-domain-bridge.js');
  const fixture = await mkdtemp(fileURLToPath(new URL('../.cookie-bridge-fixture-', import.meta.url)));
  t.after(() => rm(fixture,{recursive:true,force:true}));
  const definitionPath = join(fixture,'definitions.cjs');
  await writeFile(definitionPath, "const {z}=require('zod');module.exports.createWebCoreDomainToolDefinitions=()=>"+JSON.stringify(consoleWebDomainToolNames)+".map(consoleName=>({consoleName,canonicalName:'web.fixture',capabilityName:consoleName==='write.web.page.click'?'web.click':'web.fixture',route:'/click',access:consoleName.startsWith('read_.')?'read':'write',description:'fixture',inputSchema:z.object({expectedTargetId:z.string().optional(),expectedPageRevision:z.string().optional(),expectedFormRevision:z.string().optional(),text:z.string().optional(),selector:z.string().optional(),nth:z.number().optional()}).strict(),toPayload:x=>x}));");
  const calls=[];
  const worker=createServer(async (req,res)=>{
    let raw='';for await(const chunk of req)raw+=chunk;
    const body=JSON.parse(raw);calls.push({route:req.url,body,auth:req.headers.authorization});
    res.setHeader('content-type','application/json');
    res.end(JSON.stringify({ok:true,status:'WEB_COOKIE_OPTIONAL_REJECTED',verified:true,retrySafe:false,
      actionEvidenceId:body.actionEvidenceId,actionEvidenceScope:'worker',actionEvidenceSha256:'d'.repeat(64)}));
  });
  worker.listen(0,'127.0.0.1');await once(worker,'listening');
  t.after(()=>new Promise(resolve=>worker.close(resolve)));
  const env={BROWSER_MCP_CORE_DOMAIN_DEFINITIONS_PATH:definitionPath,BROWSER_MCP_BROWSER_WORKER_URL:'http://127.0.0.1:'+worker.address().port,
    BROWSER_MCP_BROWSER_WORKER_TOKEN:'fixture-token',CONSOLE_MCP_VISIBLE_OS_LEASES:''};
  const previous=Object.fromEntries(Object.keys(env).map(k=>[k,process.env[k]]));
  Object.assign(process.env,env);
  t.after(()=>{for(const [k,v] of Object.entries(previous)){if(v===undefined)delete process.env[k];else process.env[k]=v;}});
  const registered=new Map();
  registerWebDomainBridgeTools({registerTool(name,config,handler){registered.set(name,{config,handler});}},{mode:'bearer',bearerTokens:['fixture']});
  const click=registered.get('write.web.page.click');
  const input={...approved,browserSession:'isolated'};
  const parsed=click.config.inputSchema.parse(input);
  for(const change of [{approved:false},{selector:'#accept'},{expectedUrl:undefined},{browserSession:undefined}]){
    const refused=JSON.parse((await click.handler({...parsed,...change})).content[0].text);
    assert.equal(refused.status,'WEB_APPROVAL_REQUIRED');
  }
  assert.equal(calls.length,0);
  const result=JSON.parse((await click.handler(parsed)).content[0].text);
  assert.equal(result.status,'WEB_COOKIE_OPTIONAL_REJECTED');assert.equal(result.ok,true);
  assert.equal(calls.length,1);assert.equal(calls[0].route,'/cookie-reject-optional');
  assert.equal(calls[0].auth,'Bearer fixture-token');
  assert.equal(calls[0].body.expectedTargetId,input.expectedTargetId);
  assert.equal(calls[0].body.selector,undefined);
  assert.equal(resolvePairedWebDispatch('/cookie-reject-optional','write',new URL('http://127.0.0.1:8791'),'token',{identity:'fixture'}).route,'/lease-v1/cookie-reject-optional');
  assert.equal(resolvePairedWebDispatch('/cookie-reject-optional','write',new URL('http://127.0.0.1:8791'),'token',null).ok,false);
});
