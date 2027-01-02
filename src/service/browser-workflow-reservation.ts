import { createHash, randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { getMcpRequestContext } from "../Infrastructure/Diagnostics/RequestContext.js";
import { acquireVisibleProcessLease, inspectVisibleProcessLeaseRoot, runWithHeldVisibleProcessLease, type ProcessLease } from "./visible-browser-process-lock.js";

type HeldLease = Extract<ProcessLease,{ok:true}>;
export type WorkflowResource = { endpoint:string; browserInstance:string; targetId:string; level:"browser"|"target" };
type Resource = WorkflowResource;
export type WorkflowFence = { workflowId:string; generation:string };
type Fence = WorkflowFence;
type Disposition = "verified"|"not_attempted"|"uncertain";
type Entry = {
  owner:string; fence:Fence; resource:Resource; lease:HeldLease; workflowLease:HeldLease; rootIdentity:string;
  started:number; expires:number; inFlight:boolean; closing:boolean; uncertain:boolean;
  timer?:ReturnType<typeof setTimeout>; finishing?:Promise<void>;
};
const MAX_TTL_MS=30000, MAX_LIFETIME_MS=300000, MAX_RESERVATIONS=128;
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const fail=(code:string):never=>{throw Object.assign(new Error(code),{code,automatic_retry_allowed:false});};
const key=(r:Resource)=>JSON.stringify([r.endpoint,r.browserInstance]);
const emptyCredential=createHash("sha256").update("").digest("hex");

function authenticatedOwner():string {
  const scope=getMcpRequestContext()?.browserBindingScope;
  if(!scope || !/^[a-zA-Z0-9_.-]{1,128}:[a-f0-9]{64}$/.test(scope) || scope.endsWith(":"+emptyCredential))
    return fail("WEB_WORKFLOW_AUTH_REQUIRED");
  return createHash("sha256").update(scope).digest("hex");
}
function validateResource(r:Resource) {
  if (!r || !["http://127.0.0.1:9223","http://127.0.0.1:9224"].includes(r.endpoint) ||
      !/^\/devtools\/browser\/[a-zA-Z0-9-]{1,128}$/.test(r.browserInstance) ||
      !/^[a-f0-9]{32}$/i.test(r.targetId) || !["browser","target"].includes(r.level))
    fail("WEB_WORKFLOW_RESOURCE_INVALID");
}
function ttl(value:number) {
  if(!Number.isInteger(value)||value<1||value>MAX_TTL_MS) fail("WEB_WORKFLOW_TTL_INVALID");
  return value;
}
const sameResource=(a:Resource,b:Resource)=>a.endpoint===b.endpoint&&a.browserInstance===b.browserInstance&&a.targetId===b.targetId&&a.level===b.level;

/**
 * One Console process owns the in-memory fencing registry, while existing
 * kernel leases enforce resource exclusion across processes. No token or
 * request header alone grants kernel ownership. Browser reservations arm the
 * existing durable recovery barrier for their entire lifetime. Target scope is
 * read-only until a target-scoped recovery protocol exists.
 */
export class BrowserWorkflowReservations {
  private entries=new Map<string,Entry>();
  private pending=new Set<string>();

  async reserve(workflowId:string,resource:Resource,ttlMs:number,verify?:(held:()=>boolean)=>Promise<void>):Promise<Fence & {expiresInMs:number}> {
    const owner=authenticatedOwner();validateResource(resource);ttl(ttlMs);
    if(!uuid.test(workflowId)) fail("WEB_WORKFLOW_ID_INVALID");
    if(this.entries.has(workflowId)||this.pending.has(workflowId)) fail("WEB_WORKFLOW_BUSY");
    if(this.entries.size+this.pending.size>=MAX_RESERVATIONS) fail("WEB_WORKFLOW_CAPACITY");
    if(process.platform!=="linux"||process.env.CONSOLE_MCP_VISIBLE_OS_LEASES!=="required") fail("WEB_WORKFLOW_AUTHORITY_UNAVAILABLE");
    const root=inspectVisibleProcessLeaseRoot();
    if(!root) return fail("CROSS_PROCESS_LEASE_UNAVAILABLE");
    this.pending.add(workflowId);
    let held:HeldLease|undefined, workflowLease:HeldLease|undefined, transferred=false;
    try {
      // Reuse the same kernel authority to fence the workflow ID even across Console processes.
      const claim=await acquireVisibleProcessLease(JSON.stringify(["workflow",workflowId]),"browser",null);
      if(!claim.ok) return fail(claim.reason);
      workflowLease=claim;
      const result=await acquireVisibleProcessLease(key(resource),resource.level,resource.level==="target"?resource.targetId:null);
      if(!result.ok) return fail(result.reason);
      held=result;
      if(!held.isHeld()||inspectVisibleProcessLeaseRoot()?.identity!==root.identity) fail("CROSS_PROCESS_LEASE_UNAVAILABLE");
      if(verify) await verify(()=>Boolean(held?.isHeld()&&workflowLease?.isHeld()&&inspectVisibleProcessLeaseRoot()?.identity===root.identity));
      if(!workflowLease.isHeld()||!held.isHeld()||inspectVisibleProcessLeaseRoot()?.identity!==root.identity) fail("CROSS_PROCESS_LEASE_UNAVAILABLE");
      if(resource.level==="browser") await held.armRecoveryBarrier();
      if(!workflowLease.isHeld()||!held.isHeld()||inspectVisibleProcessLeaseRoot()?.identity!==root.identity) fail("CROSS_PROCESS_LEASE_UNAVAILABLE");
      const started=performance.now(),fence={workflowId,generation:randomUUID()};
      const e:Entry={owner,fence,resource:{...resource},lease:held,workflowLease,rootIdentity:root.identity,
        started,expires:started+ttlMs,inFlight:false,closing:false,uncertain:false};
      this.entries.set(workflowId,e);transferred=true;this.schedule(e);
      return {...fence,expiresInMs:ttlMs};
    } finally {
      this.pending.delete(workflowId);
      if(!transferred) {
        try { if(held) await held.release(); }
        finally { if(workflowLease) await workflowLease.release(); }
      }
    }
  }

  private lookup(fence:Fence):Entry {
    const owner=authenticatedOwner();
    const e=this.entries.get(fence?.workflowId);
    if(!e||e.owner!==owner||e.fence.generation!==fence?.generation) return fail("WEB_WORKFLOW_FENCE_STALE");
    return e;
  }
  private healthy(e:Entry) {
    return e.lease.isHeld()&&e.workflowLease.isHeld()&&inspectVisibleProcessLeaseRoot()?.identity===e.rootIdentity;
  }
  private schedule(e:Entry) {
    if(e.timer) clearTimeout(e.timer);
    e.timer=setTimeout(()=>{
      e.closing=true;
      if(!e.inFlight) void this.finish(e).catch(()=>{ /* fault remains fenced */ });
    },Math.max(1,Math.ceil(e.expires-performance.now())));
    e.timer.unref();
  }
  private finish(e:Entry):Promise<void> {
    if(e.inFlight) return Promise.resolve();
    e.closing=true;
    if(e.timer) clearTimeout(e.timer);
    return e.finishing??=(async()=>{
      // Never clear a recovery barrier on an uncertain or lost lease.
      try {
        if(e.resource.level==="browser"&&!e.uncertain) {
          if(!this.healthy(e)) e.uncertain=true;
          else try { await e.lease.clearRecoveryBarrier(); }
          catch(error) { e.uncertain=true; throw error; }
        }
      } finally {
        try { await e.lease.release(); } finally { await e.workflowLease.release(); }
      }
      this.entries.delete(e.fence.workflowId);
    })();
  }
  resourceFor(fence:Fence):Resource { return {...this.lookup(fence).resource}; }
  renew(fence:Fence,ttlMs:number):{expiresInMs:number} {
    const e=this.lookup(fence);ttl(ttlMs);
    const now=performance.now();
    if(e.closing||now>=e.expires||e.uncertain||!this.healthy(e)) return fail("WEB_WORKFLOW_FENCE_STALE");
    e.expires=Math.min(now+ttlMs,e.started+MAX_LIFETIME_MS);
    if(e.expires<=now) return fail("WEB_WORKFLOW_FENCE_STALE");
    this.schedule(e);return {expiresInMs:Math.floor(e.expires-now)};
  }
  async release(fence:Fence):Promise<{released:boolean;draining:boolean;recoveryRequired:boolean}> {
    const e=this.lookup(fence);
    e.closing=true;
    if(e.inFlight) return {released:false,draining:true,recoveryRequired:e.uncertain};
    await this.finish(e);
    return {released:true,draining:false,recoveryRequired:e.uncertain};
  }
  // Only reviewed internal handlers may call this entrypoint. They must still
  // independently prove the current target, native state and action approval.
  async run<T>(fence:Fence,resource:Resource,mutation:boolean,
    operation:(held:()=>boolean)=>Promise<{value:T;disposition:Disposition}>):Promise<T> {
    const e=this.lookup(fence);validateResource(resource);
    if(!sameResource(e.resource,resource)) return fail("WEB_WORKFLOW_RESOURCE_MISMATCH");
    if(mutation&&resource.level!=="browser") return fail("WEB_WORKFLOW_MUTATION_REQUIRES_BROWSER_SCOPE");
    if(e.inFlight) return fail("WEB_WORKFLOW_BUSY");
    if(e.closing||performance.now()>=e.expires||e.uncertain||!this.healthy(e)) return fail("WEB_WORKFLOW_FENCE_STALE");
    e.inFlight=true;
    try {
      const result=resource.level==="browser"
        ? await runWithHeldVisibleProcessLease(key(resource),e.lease,()=>operation(()=>this.healthy(e)&&!e.closing&&performance.now()<e.expires))
        : await operation(()=>false);
      if(!this.healthy(e)) return fail("WEB_WORKFLOW_LEASE_LOST");
      if(!result||!["verified","not_attempted","uncertain"].includes(result.disposition)) return fail("WEB_WORKFLOW_OUTCOME_UNKNOWN");
      if(result.disposition==="uncertain"){e.uncertain=mutation;e.closing=true;}
      return result.value;
    } catch(error) {
      if(mutation){e.uncertain=true;e.closing=true;}
      throw error;
    } finally {
      e.inFlight=false;
      if(e.closing||performance.now()>=e.expires) await this.finish(e);
    }
  }
}
export const browserWorkflowReservations=new BrowserWorkflowReservations();
