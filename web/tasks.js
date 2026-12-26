// Atomic edits and staged views use the same computations. A staged
// iterator owns its scratch state and publishes only a completed result.
(function () {
  'use strict';
  const X=window.TX;
  // A boosted continuation can repeatedly run ahead of rendering when
  // indexing one huge thread. Return to the ordinary task queue instead.
  X.yieldTask=(delay=0)=>!delay && typeof globalThis.scheduler?.postTask==='function' ? scheduler.postTask(()=>{}) :
    new Promise(resolve=>setTimeout(resolve,delay));
  function batch(steps) {
    const deadline=typeof performance==='undefined' ? null : performance.now()+12;
    let result;
    do {result=steps.next();} while (!result.done && (!deadline || performance.now()<deadline));
    return result;
  }
  function finish(steps) {
    let result;
    do {result=steps.next();} while (!result.done);
    return result.value;
  }
  async function prepare(steps,cancelled,result=batch(steps)) {
    while (!result.done) {
      await X.yieldTask();
      if (cancelled?.()) return;
      result=batch(steps);
    }
    return result.value;
  }
  // An input can change while its previous search is running. Stop the
  // old iterator even if the new one fails in its first batch. A task may
  // fill independent cells as it goes or publish a complete result.
  function latest(setBusy) {
    let active;
    function cancel() {
      if (!active) return;
      active=null;
      setBusy(false);
    }
    async function run(steps,publish,delay=0) {
      cancel();
      const first=delay ? undefined : X.tasks.batch(steps);
      if (first?.done) {publish?.(first.value);return;}
      active=steps;
      setBusy(true);
      try {
        if (delay) {
          await X.yieldTask(delay);
          if (active!==steps) return;
        }
        const result=await prepare(steps,()=>active!==steps,first);
        if (active===steps) {cancel();publish?.(result);}
      } finally {
        if (active===steps) cancel();
      }
    }
    return {run,cancel,get busy(){return !!active;}};
  }
  X.tasks={finish,batch,prepare,latest};
})();
