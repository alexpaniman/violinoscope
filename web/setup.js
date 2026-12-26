// Edit the shared path tree. A draft can contain several gestures before the report is reindexed.
(function () {
  'use strict';
  const X=window.TX, {$,esc,clamp}=X, M=X.setupModel, chart=X.setupChart;
  const {display,caption}=M;
  const panel=$('setup'), loading=$('setup-loading'), retry=$('setup-retry');
  const stacked=matchMedia('(max-width:800px)');
  let saved=null,draft=null,roles='',review,committed,graph,selection=[],win=[0,1];
  let delta,dirty=false,busy=false,extend=false,drag=null,suppressClick=false,focusPath=null,tap=null;
  let listed=null, listedVersion, editing=null, scope, pending=null, restoring=null, requestedName=null, fromList=false;
  const history=[],future=[];
  function showLoading(show) {
    if (show===!loading.hidden) return;
    loading.hidden=!show;
    // Keep the previous preview in place while preparing an edit. It
    // cannot accept another gesture after its mapping has been released.
    for (const child of panel.children) if (child!==loading) child.inert=show;
  }
  function status() {
    if (!X.layout.ready) return;
    const active=X.alignment.spec, fills=X.viewKey();
    if (X.S.view!=='setup') {
      cancelDrag();X.setupPicker.close();pending=requestedName=null;showLoading(false);
      if (X.setupPaths.preparing) X.setupPaths.release();
    }
    if (!busy && active!==saved) {
      saved=draft=active;history.length=future.length=0;dirty=false;delta=null;committed=null;
      selection=[];focusPath=null;extend=false;invalidate();
    }
    if (fills!==roles) {
      cancelDrag();X.setupPicker.close();roles=fills;win=[0,1];selection=[];focusPath=null;extend=false;note('');
      scope=X.alignment.scope(X.S.side);
      X.setupPaths.reset();$('setup-custom').hidden=true;committed=null;invalidate();
    }
    committed ||= X.alignment.presence(X.S.side,X.S.range);
    const {unmatched}=committed;
    const tab=$('open-setup'), badge=$('setup-badge');
    tab.disabled=false;badge.hidden=!dirty && !unmatched;
    badge.textContent=dirty?'•':X.compactInt(unmatched);
    tab.setAttribute('aria-label','Setup');
    tab.title=dirty?'Setup has unapplied rules':unmatched ? X.fmtInt(unmatched)+(unmatched===1?' path appears':' paths appear')+' on only one side · Review in Setup' : 'Edit and match span paths';
    tab.setAttribute('aria-description',tab.title);
  }
  function invalidate() {
    review=graph=listed=pending=restoring=editing=tap=null;
    chart.release();
    X.setupPaths.release();
    showLoading(false);
  }
  function* previewSteps() {
    const review=yield* X.alignment.review.steps(draft,X.S.side,X.S.range);
    yield;
    // A missing phase can require checking the last recorded path.
    // Complete that scan before mounting the graph, list and minimap.
    yield* X.setupRules.impactSteps(review,dirty);
    const graph=yield* M.graph(review,!X.S.range);
    yield* X.nav.miniSteps(graph.chart,1);
    return {review,graph};
  }
  // The iterator identifies the exact draft, range and dataset selection.
  // Leaving Setup or changing any of them invalidates its remaining work.
  async function resume(steps,first,accept) {
    pending=steps;
    showLoading(true);
    retry.hidden=true;
    loading.firstElementChild.textContent=graph ? 'Finding matched paths…' : dirty ? 'Updating the preview…' : 'Preparing span paths…';
    try {
      const next=await X.tasks.prepare(steps,()=>pending!==steps,first);
      if (pending!==steps) return;
      pending=null;showLoading(false);
      accept(next);
    } catch (e) {
      if (pending!==steps) throw e;
      pending=null;retry.hidden=false;
      loading.firstElementChild.textContent='Could not prepare paths. '+e.message;
    }
  }
  function model() {
    if (!graph && loading.hidden && X.S.view==='setup' && X.layout.ready) {
      const steps=previewSteps(), first=X.tasks.batch(steps);
      if (first.done) ({review,graph}=first.value);
      else resume(steps,first,next=>{
        ({review,graph}=next);
        render();X.nav.draw();
      });
    }
    return graph;
  }
  const note=message=>{$('setup-hint').textContent=message;};
  const leaf=()=>selection.at(-1);
  // Both a chain and a drop need a destination with a different presence.
  const canMatch=()=>review.paired && review.unmatched>0;
  const snapshot=()=>({config:draft,path:leaf()?.path,win,roles});
  function stage(next,path,message) {
    if (busy || !M.compare(draft,next).edits.length) return;
    history.push(snapshot());
    if (history.length>100) history.shift();
    future.length=0;
    restore(next,path);note(message);
  }
  function restore(next,path,previous) {
    cancelDrag();X.setupPicker.close();
    $('setup-find').value='';
    draft=next;delta=M.compare(saved,draft);dirty=!!delta.edits.length;invalidate();
    restoring={path,previous,fromMatch:$('setup-match').contains(document.activeElement)};
    $('setup-custom').hidden=true;selection=[];extend=false;focusPath=null;
    status();render();X.nav.draw();
  }
  function step(from,to) {
    if (busy || !from.length) return;
    const edit=from.pop();
    to.push(snapshot());
    restore(edit.config,edit.path,edit.roles===roles && edit.win);
    note(from===history ? 'Edit undone.' : 'Edit redone.');
  }
  const undo=()=>step(history,future), redo=()=>step(future,history);
  async function apply() {
    if (busy || !dirty) return !busy;
    const request=new AbortController(), stop=$('setup-stop');
    stop.onclick=()=>request.abort();
    stop.hidden=false;
    busy=true;
    if (graph && X.S.view==='setup') controls();
    note('Updating all report views…');
    try {
      await X.alignment.apply(draft,note,request.signal);
      saved=draft;dirty=false;delta=listed=null;
      committed=review && {shared:review.shared,unmatched:review.unmatched};
      note('Rules applied. '+X.recordingHint);
      return true;
    } catch (e) {
      note(request.signal.aborted ? 'Canceled. Your draft is unchanged.' : e.message);
      return false;
    } finally {
      stop.hidden=true;stop.onclick=null;
      busy=false;status();
      if (X.S.view==='setup') {
        render();
        if (request.signal.aborted) $('setup-apply').focus({preventScroll:true});
      }
    }
  }
  function setWindow(a,b) {
    if (!graph) return;
    cancelDrag();X.setupPicker.close();
    win=bounds(a,b-a);frames();X.nav.draw();
  }
  function bounds(a,width) {
    const span=clamp(width,1e-12,1), left=clamp(a,0,1-span);
    return [left,left+span];
  }
  function reveal(n) {
    const bar=n.bar;
    if (!bar) return;
    const width=$('setup-frames').clientWidth, [a,b]=win;
    const visible=Math.min(b,bar.x1)-Math.max(a,bar.x0);
    if (visible*width/(b-a)>=Math.min(144,width/2)) return;
    const span=(bar.x1-bar.x0)*Math.max(1.5,width/200);
    win=bounds((bar.x0+bar.x1-span)/2,span);
  }
  const scrollToFrame=chart.scrollTo;
  function zoom(n) {
    const bar=n?.bar;
    if (bar) setWindow(bar.x0,bar.x1);
  }
  function drawMini(...args) {chart.drawMini(graph,...args);}
  function frames() {chart.render(graph,win);}
  function mark() {
    chart.highlight(selection,focusPath,!!drag?.moving);
    X.setupPaths.highlight(leaf());
  }
  function pick(n,add=false) {
    if (!n || busy) return false;
    if (n.depth===0) {if (add) return false;selection=[];}
    else if (canMatch() && (add || extend) && selection.length) {
      const chain=M.chain(selection[0],n);
      if (!chain.length) {note('Choose an ancestor or descendant of the selected span.');return false;}
      selection=chain;
    } else selection=[n];
    X.setupPicker.close();$('setup-custom').hidden=true;
    focusPath=n;fromList=false;extend=false;mark();controls();note('');
    // On wide screens the editor scrolls independently of the chart.
    $('setup-selected').closest('.setup-editor').scrollTop=0;
    return true;
  }
  function translate(to) {
    const n=leaf();if (!n || busy) return;
    const message=to ? '' : n.kids ? 'Children moved to '+caption(n.parent.path)+'.' : 'Span skipped in the preview.';
    stage(M.move(draft,review,n,to),to,message);
  }
  function merge(n) {
    if (M.canMerge(selection,n)) translate(n.path);
    else note('Choose a differently colored path in a sibling branch.');
  }
  function rename() {
    const input=$('setup-name'),name=input.value.trim();
    if (!name || !leaf()) {input.focus();return;}
    if (name===leaf().name) {note('Choose a different name.');input.select();return;}
    input.blur();
    translate([...leaf().path.slice(0,-1),name]);
  }
  function inspectPath(source) {
    if (busy || !source) return;
    const match=$('setup-match'), entering=!match.contains(document.activeElement);
    X.setupPaths.reveal(source);
    browse(source,false,false);
    if (entering) $(match.hidden?'setup-deselect':'setup-use-match').focus({preventScroll:true});
  }
  const timingHint='Times include child calls. Percentages use the total duration of visible units on that side. Overlapping calls can exceed 100%.';
  function duration(n,side=n.mask) {
    const key=side===1 ? 'left' : 'right', total=graph.root[key];
    return X.fmtUs(n[key]/1000)+(total>0 ? ' ('+X.fmtPct(n[key]/total)+')' : '');
  }
  function pathStats(n) {
    const metric=side=>'<span class="setup-side" data-fill="'+side+'" title="'+timingHint+'">'+
      (review.paired ? M.presence[side] : 'Total')+' '+esc(duration(n,side))+'</span>';
    return (n.mask&1 ? metric(1) : '')+(n.mask&2 ? metric(2) : '');
  }
  function renameStatus() {
    const n=leaf(), value=$('setup-name').value.trim(), button=$('setup-rename');
    const changed=n && value && value!==n.name;
    const existing=changed && graph.find([...n.parent.path,value]);
    button.disabled=busy || !changed;
    button.textContent=existing ? 'Merge' : 'Rename';
    const warning=$('setup-combine');
    warning.hidden=!existing;
    warning.textContent=existing ? 'This name already exists here. Merging combines the paths and their children.' : '';
  }
  function instructions(filteredSide,canChoose) {
    if (filteredSide) return ['The time range hides one side of the comparison.'];
    if (!graph.chart.rects.length) return [X.S.range ? 'The current duration filter hides all paths.' :
      'No dataset is assigned to the left or right side.'];
    if (!graph.items.length) return [Object.keys(draft).length ?
      'No child spans remain in this preview. Review the rules below to restore paths.' :
      'Only the unit itself was recorded. There are no child paths to edit.'];
    if (!review.paired) return ['Select a path to rename it, change its location or skip a wrapper.',
      canChoose ? 'Choose a left and a right dataset to compare paths.' : ''];
    if (!canMatch()) return ['Every path is shared. Select a path to rename it or skip a wrapper on both sides.'];
    return ['Paths match by name and caller. Select a bar or row to merge renamed calls or skip a wrapper. Leave genuine differences unmatched.',
      matchMedia('(pointer:coarse)').matches ? 'Tap “Merge into…” to choose the destination.' :
        'Drag a bar onto another color to merge. Shift-click to select a chain.'];
  }
  function shortcuts() {
    const highlight=$('setup-highlight'), inspect=$('setup-longest'), path=graph.longest;
    highlight.hidden=!!leaf() || !X.S.name || !graph.items.length;
    highlight.disabled=busy;
    if (!highlight.hidden) {
      highlight.textContent='Find “'+X.S.name+'”';
      highlight.title='Find the highlighted span in these paths';
    }
    inspect.hidden=!!leaf() || !path || !!graph.suggestions?.sources.length || !highlight.hidden;
    inspect.disabled=busy;
    if (!inspect.hidden) {
      inspect.dataset.fill=path.mask;
      inspect.textContent='Inspect longest unmatched path · '+duration(path);
      inspect.title=path.name+' · '+M.presence[path.mask]+'. '+timingHint;
    }
  }
  function controls() {
    const n=leaf(), readonly=busy || !n, selected=$('setup-selected'), help=$('setup-help');
    const canChoose=X.data.groups.length>1;
    const missing=X.setupRules.missing;
    const filteredSide=X.S.range && scope.paired && !review.paired && graph.chart.rects.length;
    $('setup-edit-title').textContent=selection.length>1 ? 'Chain · '+selection.length+' spans' : n ? 'Selected path' : 'Path editor';
    $('setup-deselect').hidden=!n;
    $('setup-datasets').hidden=!!n || review.paired || (!canChoose && graph.chart.rects.length>0);
    $('setup-datasets').textContent=filteredSide?'Clear time range':'Choose datasets…';
    if (n) {
      const grouped=n.datasets.some(X.alignment.isGrouped);
      const applied=(grouped?'Applies to all groups in ':'Applies to ')+n.datasets.map(X.groupName).join(', ');
      selected.innerHTML='<span class="setup-full" title="'+esc(display(n.path))+'">'+esc(caption(n.path.slice(0,-1)))+' / <strong>'+esc(n.name)+'</strong></span>'+
        '<span class="setup-summary"><span class="setup-sources">'+esc(applied)+'</span>'+pathStats(n)+'</span>';
      const names=selected.firstElementChild;
      names.scrollTop=names.scrollHeight;
      help.textContent=extend ? 'Select an ancestor or descendant in the chart to move the end of the chain.' :
        selection.length>1 ? 'Merge moves the last span and its children. The parent spans stay in place.' :
        n.kids ? 'Skip moves children up one level.' :
        'Skip leaves this span out of the analysis.';
    } else {
      const [guide,hint='']=instructions(filteredSide,canChoose);
      selected.textContent=guide;
      help.textContent=hint;
      if (graph.items.length && missing.length && !filteredSide) {
        const count=missing.length;
        help.textContent=(count===1 ? 'One layout name is' : X.fmtInt(count)+' layout names are')+
          ' missing from the preview. Select a path to rename it using a layout name.';
      }
    }
    shortcuts();
    $('setup-actions').hidden=!n;
    const match=$('setup-match'), start=$('setup-review');
    const suggestions=graph.suggestions;
    const sources=suggestions?.sources, count=sources?.length || 0;
    start.hidden=!!n || !count;
    start.disabled=busy;
    if (!start.hidden) start.textContent='Review '+X.fmtInt(count)+' possible '+(count===1?'match':'matches');
    const target=selection.length===1 && !extend && suggestions?.pairs.get(n);
    match.hidden=!target;
    if (target) {
      const side=match.querySelector('.setup-side'), path=match.querySelector('strong');
      side.dataset.fill=target.mask;
      side.textContent='Possible match in '+target.datasets.map(X.groupName).join(', ');
      side.title=side.textContent;
      side.nextElementSibling.textContent=duration(target);
      side.nextElementSibling.title=timingHint;
      path.textContent=caption(target.path);
      path.title=display(target.path);
      path.scrollTop=path.scrollHeight;
      help.textContent='Check that both paths measure the same work before merging.';
      $('setup-next').hidden=count<2;
    }
    help.hidden=!help.textContent;
    $('setup-extend').textContent=extend?'Pick other end':'Select chain';
    $('setup-extend').hidden=$('setup-destination').hidden=!canMatch();
    $('setup-move').hidden=canMatch();
    $('setup-use-name').hidden=!missing.length;
    const name=$('setup-name');
    if (editing!==n) {name.value=n?.name||'';editing=n;}
    $('setup-extend').setAttribute('aria-pressed',String(extend));
    $('setup-find').disabled=!graph.chart.rects.length;
    $('setup-jump-find').hidden=!graph.items.length;
    for (const el of $('setup-actions').querySelectorAll('input,button,select')) el.disabled=readonly;
    renameStatus();
    $('setup-undo').disabled=busy || !history.length;
    $('setup-redo').disabled=busy || !future.length;
    $('setup-discard').disabled=$('setup-apply').disabled=busy || !dirty;
    $('setup-apply').textContent=busy?'Applying…':'Apply rules';
    $('setup-rules').inert=$('setup-limits').inert=$('setup-custom').inert=busy;
  }
  function browse(n,zoomIn,list=true) {
    if (!pick(n)) return;
    fromList=list;
    if (zoomIn) zoom(n);
    else {reveal(n);frames();X.nav.draw();}
    scrollToFrame(n);
    revealEditor();
  }
  // On a phone the chart, editor and list share one scroll container.
  // Keep the selected path in context and the primary actions above the
  // sticky footer, even when a pending-changes message makes it taller.
  function revealEditor() {
    if (!leaf() || !stacked.matches) return;
    if (document.activeElement?.closest('.setup-browse'))
      $('setup-deselect').focus({preventScroll:true});
    const viewportTop=panel.getBoundingClientRect().top;
    const viewportBottom=panel.querySelector('.setup-footer').getBoundingClientRect().top-6;
    const start=$('setup-selected').parentElement.getBoundingClientRect().top-viewportTop;
    const match=$('setup-match');
    let end=$('setup-skip').parentElement.getBoundingClientRect().bottom-viewportBottom;
    // On short screens keep both paths and their comparison controls in view.
    if (!match.hidden && end>start) end=match.getBoundingClientRect().bottom-viewportBottom;
    panel.scrollTop+=Math.max(Math.min(0,start),end);
  }
  function render() {
    loading.style.top=panel.style.top=X.contentTop()+'px';
    // Publishing the new recording emits a layout update. The same turn
    // finishes Apply and refreshes the editor with its committed counts.
    if (busy && X.alignment.spec!==saved) return;
    if (pending || !model()) return;
    panel.dataset.ready='';
    const restore=restoring;
    if (restore) {
      restoring=null;
      const node=restore.path && graph.find(restore.path);
      if (node?.mask) focusPath=node;
      if (focusPath?.depth>0) selection=[focusPath];
      if (restore.previous) win=restore.previous;
      else if (focusPath) reveal(focusPath);
      else win=[0,1];
    }
    X.setupPaths.bind(graph,review,browse,requestedName);
    if (listed!==graph || listedVersion!==X.layout.version) {
      listed=graph;
      listedVersion=X.layout.version;
      delta ||= M.compare(saved,draft);
      X.setupRules.render(delta,draft,scope,dirty && review.paired ? committed : null,review);
    }
    controls();frames();mark();
    if (restore && focusPath) {scrollToFrame(focusPath);revealEditor();}
    if (restore?.fromMatch && (document.activeElement===document.body || $('setup-match').contains(document.activeElement)))
      $(dirty?'setup-pending':'setup-deselect').focus({preventScroll:true});
    if (requestedName && !busy) {
      requestedName=null;
      X.setupPaths.focusMatch();
    }
  }
  // A phase can refer to several call paths. Open the current draft,
  // keeping its rules, and wait for its path list before searching.
  function findName(name) {
    selection=[];focusPath=null;extend=false;win=[0,1];
    $('setup-custom').hidden=true;
    note('');
    requestedName=name;
    X.go('setup');
  }
  const {button:hit,frame}=chart;
  function keydown(e) {
    if (busy && e.key==='Escape') {
      e.preventDefault();$('setup-stop').click();return true;
    }
    if (e.key==='Escape' && drag) {cancelDrag();mark();note('Drag canceled.');e.preventDefault();return true;}
    if (drag?.moving) {e.preventDefault();return true;}
    if (e.key==='Escape' && e.target.closest('#setup-custom')) {
      e.preventDefault();$('setup-cancel-path').click();return true;
    }
    if (e.key==='Escape' && e.target.closest('#setup input')) {
      if (e.target===$('setup-name')) {e.target.value=leaf()?.name || '';renameStatus();}
      if (e.target.type!=='search' || !e.target.value) e.target.blur();
      return true;
    }
    if (e.target.closest('input,select,textarea')) return false;
    const k=e.key.toLowerCase();
    if ((e.ctrlKey || e.metaKey) && k==='z') {e.preventDefault();if(e.shiftKey)redo();else undo();return true;}
    if (!graph) return false;
    if (!e.ctrlKey && !e.metaKey && !e.altKey && k==='f') {e.preventDefault();fit();return true;}
    if (e.ctrlKey || e.metaKey || e.altKey || !e.target.closest('#setup,#ov-fit')) return false;
    if (k==='backspace' || k==='delete') {
      if (!e.target.closest('#setup-frames,#setup-actions')) return false;
      if (!e.repeat && leaf()) {
        const focused=frame(hit(e.target));
        if (!focused || selection.includes(focused) || pick(focused)) translate(null);
      }
    }
    else if (k==='f2' && leaf()) {$('setup-name').focus();$('setup-name').select();}
    else if (k==='escape') dismiss();
    else return false;
    e.preventDefault();return true;
  }
  function cancelDrag() {
    if (!drag) return;
    const {over,moving,id}=drag;
    drag=null;
    over?.removeAttribute('data-over');
    $('setup-preview').hidden=true;
    if (moving) {
      suppressClick=true;
      const box=$('setup-frames');
      if (box.hasPointerCapture(id)) box.releasePointerCapture(id);
      for (const el of box.querySelectorAll('[data-target]')) el.removeAttribute('data-target');
    }
  }
  function preview(e,{node:target,el}) {
    const tip=$('setup-preview'), n=leaf(), valid=M.canMerge(selection,target);
    if (drag.over!==el) {
      drag.over?.removeAttribute('data-over');drag.over=el;
      if (el && valid) el.setAttribute('data-over','');
    }
    const reason=target?.mask===n.mask ? 'Choose a different color' : 'Choose a sibling branch';
    tip.textContent=display(n.path)+' · '+[...n.datasets].map(X.groupName).join(', ')+
      (valid ? ' → '+display(target.path) : ' · '+reason);
    tip.hidden=false;
    tip.style.left=clamp(e.clientX+12,6,innerWidth-tip.offsetWidth-6)+'px';
    tip.style.top=(e.clientY+tip.offsetHeight+22<innerHeight ? e.clientY+16 : e.clientY-tip.offsetHeight-12)+'px';
  }
  function dismiss() {
    const n=leaf();
    extend=false;selection=[];$('setup-custom').hidden=true;controls();mark();note('');
    if (!n || !stacked.matches) return;
    if (fromList) X.setupPaths.returnToList();
    else {panel.scrollTop=0;scrollToFrame(n,true);}
  }
  function fit() {
    if (!graph) return;
    if (stacked.matches) panel.scrollTop=0;
    setWindow(0,1);$('setup-chart-scroll').scrollTop=0;
  }
  function init() {
    X.on('name',()=>{if (graph && X.S.view==='setup') shortcuts();});
    retry.onclick=()=>{showLoading(false);render();X.nav.draw();};
    const box=$('setup-frames');
    window.addEventListener('blur',cancelDrag);
    window.addEventListener('resize',cancelDrag);
    box.onfocusin=e=>{
      const n=frame(hit(e.target));if (n) {focusPath=n;mark();}
    };
    box.onkeydown=e=>{
      const n=frame(hit(e.target));if (!n) return;
      if (!['ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Home','End'].includes(e.key)) return;
      e.preventDefault();
      const target=chart.adjacent(n,e.key);
      if (!target) return;
      extend=false;
      if (!pick(target,e.shiftKey)) return;
      if (target.depth>0) X.setupPaths.reveal(target);
      reveal(target);frames();X.nav.draw();scrollToFrame(target,true);
    };
    box.onclick=e=>{
      if (e.target.id==='setup-clear') {X.setRange(null);return;}
      if (suppressClick && e.detail) {suppressClick=false;return;}
      const el=hit(e.target), n=e.detail && tap || chart.at(e);
      tap=null;
      if (!pick(n,e.shiftKey) || !n.depth) return;
      X.setupPaths.reveal(n);
      if (frame(el)!==n || el.offsetWidth<24) {
        reveal(n);frames();X.nav.draw();scrollToFrame(n,true);
      }
      revealEditor();
    };
    box.ondblclick=e=>{if (!extend) zoom(chart.at(e));};
    box.onpointerdown=e=>{
      suppressClick=false;
      const n=chart.at(e);
      tap=e.pointerType==='touch' ? n : null;
      if (canMatch() && !busy && !drag && e.isPrimary && e.button===0 && n?.depth>0) drag={n,x:e.clientX,y:e.clientY,id:e.pointerId};
    };
    box.onpointermove=e=>{
      if (!drag || drag.id!==e.pointerId) return;
      if (!drag.moving) {
        const dx=e.clientX-drag.x, dy=e.clientY-drag.y;
        if (Math.hypot(dx,dy)<5) return;
        // A vertical swipe starts before the browser cancels pointer events.
        // Leave the selection alone while it scrolls the chart.
        if (e.pointerType==='touch' && Math.abs(dy)>=Math.abs(dx)) {drag=null;return;}
        // A pending chain applies to a click. A drag starts on the actual slab.
        extend=false;
        if (!selection.includes(drag.n)) pick(drag.n);
        else controls();
        drag.moving=true;box.setPointerCapture(e.pointerId);mark();
      }
      preview(e,chart.dropTarget(e));
    };
    function end(e,drop) {
      if (!drag || drag.id!==e.pointerId) return;
      const moving=drag.moving;
      cancelDrag();
      if (moving && drop) {
        const {node}=chart.dropTarget(e);
        if (node) merge(node);
      }
    }
    box.onpointerup=e=>end(e,true);box.onpointercancel=box.onlostpointercapture=e=>end(e,false);
    box.onpointerleave=()=>{if (!drag?.moving) drag=null;};
    box.addEventListener('wheel',e=>{
      const dx=e.deltaX || (e.shiftKey?e.deltaY:0), [a,b]=win;
      if (!e.ctrlKey && !e.metaKey && !(dx && b-a<1 && (e.shiftKey || Math.abs(dx)>Math.abs(e.deltaY)))) return;
      const r=box.getBoundingClientRect();
      if (e.ctrlKey || e.metaKey) setWindow(...X.flameWindow.zoom(a,b,clamp((e.clientX-r.left)/r.width,0,1),Math.exp(clamp(e.deltaY,-150,150)*.006),1));
      else setWindow(...X.flameWindow.pan(a,b,dx/r.width));
      e.preventDefault();
    },{passive:false});
    $('setup-deselect').onclick=dismiss;
    $('setup-datasets').onclick=()=>{
      if (X.S.range && scope.paired && !review.paired && graph.chart.rects.length) X.setRange(null);
      else $('comparison-presets').click();
    };
    $('setup-review').onclick=()=>inspectPath(graph.suggestions.sources.at(0));
    $('setup-longest').onclick=()=>inspectPath(graph.longest);
    $('setup-highlight').onclick=()=>findName(X.S.name);
    $('setup-use-match').onclick=()=>translate(graph.suggestions.pairs.get(leaf()).path);
    $('setup-reverse').onclick=()=>inspectPath(graph.suggestions.pairs.get(leaf()));
    $('setup-next').onclick=()=>{
      const {pairs,sources}=graph.suggestions;
      const source=leaf().mask===2 ? leaf() : pairs.get(leaf());
      inspectPath(sources.at((sources.indexOf(source)+1)%sources.length));
    };
    $('setup-name').onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();rename();}};
    $('setup-name').oninput=renameStatus;
    $('setup-rename').onclick=rename;
    $('setup-extend').onclick=()=>{
      extend=!extend;controls();note('');
      if (extend && leaf()) {
        panel.scrollTop=0;
        scrollToFrame(leaf(),true);
      }
    };
    $('setup-destination').onclick=()=>{
      if (!leaf() || busy) return;
      $('setup-custom').hidden=true;
      X.setupPicker.destinations(graph,selection,merge);
    };
    $('setup-use-name').onclick=()=>{
      if (!leaf() || busy) return;
      $('setup-custom').hidden=true;
      X.setupPicker.names(X.setupRules.missing,({name})=>{
        const input=$('setup-name');
        input.value=name;
        renameStatus();
        input.focus();
        input.select();
      });
    };
    $('setup-enter-path').onclick=$('setup-move').onclick=()=>{
      X.setupPicker.close();
      $('setup-custom').hidden=false;$('setup-path').value=display(leaf().path);$('setup-path').focus();
    };
    $('setup-custom').onsubmit=e=>{
      e.preventDefault();
      const input=$('setup-path'), names=M.parsePath(input.value);
      if (!names) {
        note('Start with '+X.UNIT+' / and enter a name after each slash.');input.focus();return;
      }
      translate(names);$('setup-custom').hidden=true;
    };
    $('setup-cancel-path').onclick=()=>{$('setup-custom').hidden=true;$(canMatch()?'setup-destination':'setup-move').focus();};
    $('setup-skip').onclick=()=>translate(null);
    $('setup-undo').onclick=undo;$('setup-redo').onclick=redo;
    $('setup-discard').onclick=()=>stage(saved,null,'Unapplied edits discarded.');
    $('setup-apply').onclick=apply;
    $('setup-rules').onclick=e=>{
      const el=e.target.closest('[data-rule]');if(!el || busy)return;
      const id=el.dataset.id,s=M.configFor(draft,id),i=Number(el.dataset.rule);
      stage(M.put(draft,id,{...s,rules:s.rules.filter((_,j)=>j!==i)}),s.rules[i].from,'Rule removed.');
    };
    $('setup-limits').onchange=e=>{
      const el=e.target;if (!el.matches('input') || busy || pending) return;
      const steps=M.strictSteps(draft,el.dataset.id,el.checked,review), first=X.tasks.batch(steps);
      const accept=next=>stage(next,null,'Path filter changed.');
      if (first.done) accept(first.value);
      else {
        // A canceled search leaves the draft unchanged. Recreate the
        // checkboxes from that draft when returning to the editor.
        listed=null;
        resume(steps,first,accept);
      }
    };
  }
  X.setup={init,render,status,model,findName,fit,setWindow,window:()=>win,drawMini,key:keydown,apply,
    get dirty(){return dirty;},get busy(){return busy;},get preparing(){return !!pending || X.setupPaths.preparing;}};
})();
