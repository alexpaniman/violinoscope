// Atomic edits and staged views use the same computations. A staged
// iterator owns its scratch state and publishes only a completed result.
(function () {
  'use strict';
  const X=window.TX;
  // A boosted continuation can repeatedly run ahead of rendering when
  // indexing one huge thread. Return to the ordinary task queue instead.
  X.yieldTask=()=>typeof globalThis.scheduler?.postTask==='function' ? scheduler.postTask(()=>{}) :
    new Promise(resolve=>setTimeout(resolve,0));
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
  // An input may change again before its previous search is ready. Do
  // small searches inline and let only the current iterator publish.
  function latest(setBusy) {
    let active;
    function cancel() {
      if (!active) return;
      active=null;
      setBusy(false);
    }
    async function run(steps,publish) {
      const first=X.tasks.batch(steps);
      if (first.done) {cancel();publish(first.value);return;}
      active=steps;
      setBusy(true);
      try {
        const result=await prepare(steps,()=>active!==steps,first);
        if (active===steps) {cancel();publish(result);}
      } finally {
        if (active===steps) cancel();
      }
    }
    return {run,cancel,get busy(){return !!active;}};
  }
  X.tasks={finish,batch,prepare,latest};
})();
