// Central worker quiescence control; pure state machine, no browser or process control.
export function createWorkerDrainController(readIngress = () => ({state:'open'})) {
  let manualDrain = false;
  function barrier() {
    try {
      const value=readIngress();
      if(value?.state==='open')return value;
      if(value?.state==='quiescing'&&/^[a-f0-9]{32}$/.test(value.generation))return value;
    }catch{}
    return {state:'unavailable'};
  }
  let active = 0;
  function snapshot() {
    const ingress=barrier();
    const draining=manualDrain||ingress.state!=='open';
    return Object.freeze({
      ingressProtocol:1,
      ingressState:ingress.state,
      ingressGeneration:ingress.state==='quiescing'?ingress.generation:null,
      status: draining ? (active === 0 ? 'WORKER_DRAINED' : 'WORKER_DRAINING') : 'WORKER_ACTIVE',
      draining,
      activeOperations: active,
      drained: draining && active === 0
    });
  }
  return Object.freeze({
    snapshot,
    beginOperation() {
      if (manualDrain || barrier().state!=='open') return null;
      active += 1;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        active -= 1;
      };
    },
    drain() { manualDrain = true; return snapshot(); },
    resume() { manualDrain = false; return snapshot(); }
  });
}
