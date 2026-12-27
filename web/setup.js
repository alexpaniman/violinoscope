// The tree previews each edit at path granularity. Coalesce successive
// gestures into one occurrence-level rebuild. No other view or download
// may consume a half-applied alignment.
(function () {
  'use strict';
  const X=window.TX, {$}=X, M=X.setupModel, view=X.setupPaths;
  const panel=$('setup'), loading=$('setup-loading'), message=loading.querySelector('span');
  const history=[],future=[];
  let tree,config,published,job,update,timer,indicator,failed=false,leave,download;
  const dirty=()=>!!job?.edit || !!update || config!==published?.config;
  const snapshot=()=>({config,history:history.slice(),future:future.slice()});
  function controls() {
    $('setup-undo').disabled=!history.length;
    $('setup-redo').disabled=!future.length;
    $('setup-reset').hidden=!config || !Object.keys(config).length;
    const locked=!!job || !tree;
    panel.querySelector('.setup-toolbar').inert=locked;
    for (const id of ['setup-columns','setup-paths','setup-recording','setup-tools']) $(id).inert=locked;
    // Keep the rail and touch controls still for short updates.
    if (failed || !(job || update)) {
      clearTimeout(indicator);indicator=null;
      loading.hidden=!failed;
    } else if (loading.hidden && !indicator) {
      indicator=setTimeout(()=>{loading.hidden=false;indicator=null;},200);
    }
    $('setup-retry').hidden=!failed;
    $('setup-stop').hidden=!(job?.edit || update);
    if (!failed) message.textContent=job ? (tree ? 'Updating tree…' : 'Preparing call tree…') : 'Updating measurements…';
  }
  function status() {
    if (!X.layout.ready) return;
    $('open-setup').disabled=false;
    if (!update && published?.config!==X.alignment.spec) {
      config=X.alignment.spec;
      history.length=future.length=0;
      published=snapshot();
      tree=job=null;
      failed=false;
      view.clear();
    }
    if (X.S.view!=='setup') {
      if (job && !job.edit) {job=null;controls();}
      view.hide();
    }
  }
  function render() {
    panel.style.top=X.contentTop()+'px';
    if (!tree && !job && !failed) prepare(config);
    if (tree) view.render();
  }
  // An operation always sees either the last complete report, or the
  // latest requested update. Switching tabs flushes the coalescing delay.
  function whenReady(action,save=false) {
    if (!dirty()) return action?.();
    if (save) download=action;
    else leave=action;
    schedule();
  }
  function schedule() {
    clearTimeout(timer);
    timer=null;
    if (job || failed) return;
    if (update) {
      if (update.config!==config) update.abort();
      return;
    }
    if (published.config!==config) {
      if (leave || download) publish();
      else timer=setTimeout(publish,160);
      return;
    }
    const save=download,go=leave;
    leave=download=null;
    save?.();
    go?.();
  }
  function observed() {
    const selectors=[];
    function visit(n) {
      if (n.span && n.span!==window.ViolinTree.GAP) {
        const names=n.sources || [n.span];
        if (names.some(X.layout.hasName)) selectors.push({names,label:X.layout.label(n.id)});
      }
      n.children.forEach(visit);
    }
    const {main,projections}=X.layout.state();
    main.children.forEach(visit);
    projections.forEach(visit);
    return selectors;
  }
  async function publish() {
    timer=null;
    const controller=new AbortController(), before=observed(), target=snapshot();
    update={config:target.config,abort:()=>controller.abort()};
    controls();
    try {
      await X.alignment.apply(target.config,text=>{if (!job) message.textContent=text;},controller.signal);
      published=target;
      const lost=before.filter(item=>!item.names.some(X.layout.hasName));
      if (lost.length && config===target.config && !job)
        X.toast((lost.length===1 ? '“'+lost[0].label+'” has' : lost.length+' phases have')+' no matching spans. Undo in Setup to restore.');
    } catch (error) {
      if (!controller.signal.aborted) {
        leave=download=null;
        X.toast('Could not align recordings. '+error.message);
        // Keep the published tree and measurements in agreement on failure.
        if (config===target.config && !job) rollback();
      }
    } finally {
      update=null;
      controls();
      schedule();
    }
  }
  function* preview(next) {
    const spec=typeof next==='function' ? yield* next() : next;
    const review=yield* X.alignment.review.steps(spec);
    yield;
    return {tree:yield* X.setupTree.build(review),spec};
  }
  async function prepare(next,edit) {
    failed=false;
    const steps=preview(next), request=job={steps,edit};
    clearTimeout(timer);timer=null;
    try {
      const first=X.tasks.batch(steps);
      if (!first.done) controls();
      const result=first.done ? first.value : await X.tasks.prepare(steps,()=>job!==request,first);
      if (job!==request) return;
      job=null;
      if (edit?.restore) {
        history.splice(0,history.length,...published.history);
        future.splice(0,future.length,...published.future);
      } else if (edit) {
        const {from,to}=edit;
        if (from) from.pop();
        else future.length=0;
        to.push({config,focus:view.focus()});
        if (to.length>100) to.shift();
      }
      tree=result.tree;config=result.spec;
      controls();
      view.bind(tree,config,edit?.focus);
      schedule();
    } catch (e) {
      if (job!==request && job) return;
      job=null;
      leave=download=null;
      if (tree && !edit?.restore) {
        X.toast('Could not update the tree. '+e.message);
        view.bind(tree,config,view.focus());
      } else {
        failed=true;
        message.textContent=e.message;
      }
      controls();
      schedule();
    }
  }
  function stage(next,path) {
    if (job || next===config) return;
    prepare(next,{to:history,focus:{path}});
  }
  function step(from,to) {
    if (job || !from.length) return;
    const {config,focus}=from.at(-1);
    prepare(config,{from,to,focus});
  }
  const undo=()=>step(history,future), redo=()=>step(future,history);
  function rollback() {
    leave=download=job=null;
    failed=false;
    update?.abort();
    // Cancel covers all gestures coalesced since the last publication.
    // A canceled or rejected edit must never turn up in Undo or Redo.
    if (config!==published.config) prepare(published.config,{restore:true});
    else {
      if (tree) view.bind(tree,config,view.focus());
      controls();schedule();
    }
  }
  function key(e) {
    const typing=e.target.closest('input,select,textarea');
    if (e.key==='Escape' && (job?.edit || update) && !typing && !view.editing) {
      e.preventDefault();rollback();return true;
    }
    if (!typing && (e.ctrlKey || e.metaKey) && e.key.toLowerCase()==='z') {
      e.preventDefault();if(e.shiftKey)redo();else undo();return true;
    }
    return !job && view.key(e);
  }
  function findName(name) {
    view.findName(name);
    X.go('setup');
  }
  function init() {
    view.init({
      move:(n,ids,to)=>stage(M.move(config,tree,n,to,ids),to || n.parent.path),
      merge:n=>stage(M.mergeHere(config,tree,n),n.path),
      restore:id=>stage(M.put(config,id,{}),null),
      filter:(id,only)=>stage(()=>M.strictSteps(config,id,only,tree),null)
    });
    $('setup-undo').onclick=undo;
    $('setup-redo').onclick=redo;
    $('setup-reset').onclick=()=>stage({},null);
    $('setup-stop').onclick=rollback;
    $('setup-retry').onclick=()=>tree ? rollback() : prepare(config);
    X.on('name',()=>{if (X.S.view==='setup') view.render();});
  }
  X.setup={init,render,status,key,findName,whenReady,
    get dirty(){return dirty();},get busy(){return !!update || !!timer;},
    get preparing(){return !!job || view.preparing;}};
})();
