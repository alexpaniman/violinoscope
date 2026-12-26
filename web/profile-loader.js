// Cold profile and Spans builds share one active request. Only the visible
// view may resume after a yield. A completed intermediate (such as the
// merged call tree) can still serve another view with the same data.
(function () {
  'use strict';
  const X=window.TX, {$,S}=X;
  const panel=$('profile-loading'), message=panel.firstElementChild, retry=panel.lastElementChild;
  let active;

  function reset() {
    if (!active) return;
    active.view.removeAttribute('aria-busy');
    active.view.inert=false;
    panel.hidden=true;
    active=null;
  }
  function failed(job,error) {
    if (active!==job) return;
    message.textContent='Could not prepare this view. '+error.message;
    retry.hidden=false;
  }
  function begin(view,key) {
    reset();
    active={key,view};
    view.setAttribute('aria-busy','true');
    view.inert=true;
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
    if (active===job) {reset();X.render();}
  }
  function refresh() {
    const flame=S.view==='flame' && S.flame==='heavy';
    if (!flame && S.view!=='spans') {reset();return;}
    const view=$(S.view);
    if (waiting()) {
      if (active?.view!==view || active.key!==null) begin(view,null);
      progress();
      return;
    }
    const key=flame ? X.flame.sourceKey() :
      JSON.stringify([X.layout.version,X.viewKey(),S.tableTree,S.tableTree && S.sel]);
    if (active?.view===view && active.key===key) return;
    reset();
    const steps=flame ? X.flame.profileSteps(key) : X.spans.profileSteps();
    let first;
    try { first=X.tasks.batch(steps); }
    catch (error) { first={error}; }
    if (first.done) return;
    begin(view,key);
    if (first.error) {failed(active,first.error);return;}
    message.textContent=flame ? S.prof==='compare' ? 'Comparing call paths…' : 'Building flame graph…' : 'Summarizing spans…';
    resume(active,steps,first);
  }
  retry.onclick=()=>{reset();X.render();};
  X.profileLoader={refresh,get busy(){return !!active;}};
})();
