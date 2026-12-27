// Cold view builds share one active request. Only the visible
// view may resume after a yield. A completed intermediate (such as the
// merged call tree) can still serve another view with the same data.
(function () {
  'use strict';
  const X=window.TX, {$,S}=X;
  const panel=$('view-loading'), message=panel.firstElementChild, retry=panel.lastElementChild;
  let active;

  function reset() {
    if (!active) return;
    active.view.removeAttribute('aria-busy');
    active.view.removeAttribute('data-refresh');
    active.view.inert=false;
    panel.hidden=true;
    active=null;
  }
  function failed(job,error) {
    if (active!==job) return;
    job.view.removeAttribute('data-refresh');
    job.view.inert=true;
    message.textContent='Could not prepare this view. '+error.message;
    retry.hidden=false;
  }
  function begin(view,key,{refresh=false,interactive=false}={}) {
    reset();
    active={key,view};
    view.setAttribute('aria-busy','true');
    view.toggleAttribute('data-refresh',refresh);
    view.inert=!interactive;
    panel.hidden=false;
    retry.hidden=true;
  }
  // A single loaded unit is useful immediately. Merging all partial data
  // on every part would rescan the recording repeatedly before its index
  // is ready. The layout event triggers one complete build instead.
  const waiting=()=>!X.layout.ready && (S.view==='spans' || X.flame.profileUnit()===null);
  function progress() {
    const [k,n]=X.layout.progress();
    message.textContent=k===n ? 'Indexing spans…' : n===1 ? 'Reading spans…' : `Reading spans · ${k} of ${n} parts`;
  }
  X.on('chunk',()=>{
    if (active?.key!==null) return;
    if (waiting()) progress();
    else X.render();
  });
  async function resume(job,steps,first) {
    try { await X.tasks.prepare(steps,()=>active!==job,first); }
    catch (error) { failed(job,error);return; }
    if (active===job) {reset();X.render();return true;}
  }
  function request() {
    if (S.view==='violins' && X.layout.ready) {
      const task=X.distributionRequest(S.mode,S.linear);
      if (!task) return;
      const previous=X.violins.G?.p;
      return {...task,label:previous ? 'Updating violins…' : 'Building violins…',
        refresh:!!previous,interactive:previous?.measuredKey===task.measuredKey};
    }
    // History and imports can also change the factors outside Phases.
    // Those views have no distribution build to prepare the shared clock.
    X.project();
    if (S.view==='phase-overview' && X.layout.ready) return X.phaseTable.request();
    if (S.view==='flame' && S.flame==='time') return {
      key:X.nav.model(),steps:()=>X.flame.timelineSteps(),label:'Preparing the time chart…'
    };
    if (S.view!=='flame' && S.view!=='spans') return;
    if (waiting()) return {key:null};
    if (S.view==='spans') {
      const key=X.spans.sourceKey();
      return {key,steps:()=>X.spans.profileSteps(key),refresh:!!$('spans-body').firstChild,
        label:S.spansQuery.trim()?'Searching spans…':'Summarizing spans…'};
    }
    const key=X.flame.sourceKey();
    return {key, steps:()=>X.flame.profileSteps(key),
      label:S.prof==='compare' ? 'Comparing call paths…' : 'Building flame graph…'};
  }
  function refresh() {
    const job=request();
    if (!job) {reset();return;}
    const view=$(S.view);
    const {key,label}=job;
    if (key===null) {
      if (active?.view!==view || active.key!==null) begin(view,null);
      progress();
      return;
    }
    if (active?.view===view && active.key===key) return;
    reset();
    const steps=job.steps();
    let first;
    try { first=X.tasks.batch(steps); }
    catch (error) { first={error}; }
    if (first.done) return;
    begin(view,key,job);
    if (first.error) {failed(active,first.error);return;}
    message.textContent=label;
    active.pending=resume(active,steps,first);
  }
  retry.onclick=()=>{reset();X.render();};
  X.viewLoader={refresh,get busy(){return !!active;},get pending(){return active?.pending;}};
})();
