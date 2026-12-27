// The add menu owns its selection and pending searches until the edit commits.
// Only the layout model can publish new phases or reveal hidden ones.
(function () {
  'use strict';
  const X=window.TX, {$,esc,clamp}=X;
  let menu, under=null, query='', ticked, mode='spans', at=null;
  const expanded = new Set(), collapsedMatches = new Set(), spanPicks = new Set(), hiddenPicks = new Set();
  let graphZoom=1, spanView='flame', graph=null, table=null, accepting=null, preparing=null;
  let highlightedPaths = new Set();
  let hover = null, selectable = [], pickerSide = null;
  function init() {
    menu = $('v-add');
    let pan=null, pinch=null, tap=null, suppressClick=false;
    const contacts=new Map();
    function touchPair() {
      const [a,b]=contacts.values();
      return {x:(a.x+b.x)/2,distance:Math.max(1,Math.hypot(a.x-b.x,a.y-b.y))};
    }
    menu.addEventListener('wheel',e=>{
      if (mode!=='flame' || !e.target.closest('.add-rows') || !(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      const delta=e.deltaY*(e.deltaMode===1 ? 16 : e.deltaMode===2 ? menu.clientHeight : 1);
      zoomGraph(graphZoom*Math.exp(-clamp(delta,-300,300)*.008),e.clientX);
    },{passive:false});
    menu.addEventListener('pointerdown',e=>{
      suppressClick=false;
      tap=null;
      if (mode!=='flame' || e.button!==0 || !e.target.closest('.picker-plot')) return;
      const list=menu.querySelector('.add-list');
      if (e.pointerType==='touch') {
        // A synthesized click can snap to a neighboring frame. Keep the
        // original hit on the menu across virtual window and layout changes.
        tap=graph?.touchTarget(e);
        contacts.set(e.pointerId,{x:e.clientX,y:e.clientY});
        if (contacts.size===2) {
          const {x,distance}=touchPair();
          pinch={zoom:graphZoom,distance,at:(list.scrollLeft+x-list.getBoundingClientRect().left)/graphZoom};
          for (const id of contacts.keys()) list.setPointerCapture(id);
          pan=null;return;
        }
      }
      pan={id:e.pointerId,x:e.clientX,y:e.clientY,left:list.scrollLeft,top:list.scrollTop,list,moved:false};
    });
    menu.addEventListener('pointermove',e=>{
      if (contacts.has(e.pointerId)) contacts.set(e.pointerId,{x:e.clientX,y:e.clientY});
      if (pinch && contacts.size===2) {
        const {x,distance}=touchPair(),list=menu.querySelector('.add-list');
        zoomGraph(pinch.zoom*distance/pinch.distance,x);
        list.scrollLeft=pinch.at*graphZoom-x+list.getBoundingClientRect().left;
        return;
      }
      if (e.pointerId!==pan?.id) return;
      if (!pan.moved && Math.hypot(e.clientX-pan.x,e.clientY-pan.y)<5) return;
      pan.moved=true;
      pan.list.setPointerCapture(e.pointerId);
      pan.list.scrollTo(pan.left+pan.x-e.clientX,pan.top+pan.y-e.clientY);
    });
    const finishPan=e=>{
      contacts.delete(e.pointerId);
      if (pinch) {pinch=null;pan=null;suppressClick=true;return;}
      if (e.pointerId!==pan?.id) return;
      suppressClick=pan.moved;
      pan=null;
    };
    menu.addEventListener('pointerup',finishPan);
    menu.addEventListener('pointercancel',finishPan);
    menu.addEventListener('click',e=>{
      if (suppressClick && e.detail) {suppressClick=false;e.stopImmediatePropagation();e.preventDefault();}
    },true);
    menu.addEventListener('keydown',e=>{
      if (mode!=='flame' || !e.target.closest('.picker-slab,.picker-zoom')) return;
      const frame=e.target.closest('[data-slab]');
      if (frame && e.key.toLowerCase()==='f') {e.preventDefault();fitSlab(frame);return;}
      const factor={'+':2,'=':2,'-':.5,'0':0}[e.key];
      if (factor===undefined) return;
      e.preventDefault();
      const route=e.target.closest('[data-slab]')?.dataset.route;
      zoomGraph(factor ? graphZoom*factor : 1);
      if (route) menu.querySelector('[data-slab][data-route="'+route+'"]')?.focus({preventScroll:true});
    });
    menu.oninput = (e) => {
      if (e.target.matches('[data-filter]')) {
        query = e.target.value;
        collapsedMatches.clear();
        renderList();
      }
    };
    menu.onpointerover = menu.onfocusin = (e) => {
      const row=e.target.closest('[data-route]');
      if (!pan?.moved) showPreview(row ? Number(row.dataset.route) : null);
    };
    menu.onpointerleave=()=>showPreview(null);
    menu.onchange = (e) => {
      if (accepting) return;
      menu.querySelector('.add-error').hidden=true;
      if (e.target.matches('[data-all]')) {
        for (const id of selectable) {
          if (e.target.checked) ticked.add(id);
          else ticked.delete(id);
        }
        syncSelection(true);
        return;
      }
      const box = e.target.closest('[data-id]');
      if (box) {
        const id=mode==='hidden' ? box.dataset.id : Number(box.closest('[data-route]').dataset.route);
        if (box.checked) ticked.add(id); else ticked.delete(id);
        syncSelection();
      }
    };
    menu.onclick = (e) => {
      if (accepting) {
        if (e.target.closest('[data-do=cancel]')) cancelAdd();
        return;
      }
      const zoom=e.target.closest('[data-graph-zoom]');
      if (zoom) {
        const factor=Number(zoom.dataset.graphZoom);
        zoomGraph(factor ? graphZoom*factor : 1);
        return;
      }
      const slab=graph?.hitTarget(e,tap);
      tap=null;
      if (slab && e.altKey) {fitSlab(slab);return;}
      if (slab && slab.getAttribute('aria-disabled')!=='true') {
        menu.querySelector('.add-error').hidden=true;
        const route=Number(slab.dataset.route);
        if (ticked.has(route)) ticked.delete(route); else ticked.add(route);
        syncSelection(true);
        return;
      }
      const side=e.target.closest('[data-picker-side]');
      if(side) {
        pickerSide=side.dataset.pickerSide;
        renderList();
        return;
      }
      const branch=e.target.closest('[data-branch]');
      if(branch) {
        const route=Number(branch.dataset.branch);
        const folds=query.trim() ? collapsedMatches : expanded;
        if (folds.has(route)) folds.delete(route); else folds.add(route);
        renderList(false,route);
        return;
      }
      const tab = e.target.closest('[data-mode]');
      if (tab) {
        menu.querySelector('.add-error').hidden=true;
        mode = tab.dataset.mode;
        ticked=mode==='hidden' ? hiddenPicks : spanPicks;
        if (mode!=='hidden') spanView=mode;
        renderHead();
        renderList();
        menu.querySelector('[data-mode="'+mode+'"]')?.focus({preventScroll:true});
        return;
      }
      const action = e.target.closest('[data-do]')?.dataset.do;
      if (action==='close') {closeAdd(true);return;}
      if (action==='clear') {
        menu.querySelector('.add-error').hidden=true;
        ticked.clear();
        syncSelection(true);
        menu.querySelector('[data-filter]').focus({preventScroll:true});
        return;
      }
      if (action==='find-conflict') {
        const search=menu.querySelector('[data-filter]');
        search.value=e.target.closest('button').dataset.name;
        search.dispatchEvent(new Event('input',{bubbles:true}));
        search.focus({preventScroll:true});
        search.select();
        return;
      }
      if (action==='add' || action==='one') accept(action==='one');
    };
    menu.onkeydown = (e) => {
      if (e.key === 'Escape') {
        if (!cancelAdd()) closeAdd(true);
        e.stopPropagation();
      }
    };
  }
  function cancelAdd() {
    if (!accepting) return false;
    accepting.cancelled=true;
    return true;
  }
  async function accept(group) {
    // Keep the picker intact until the edit succeeds. Suppress the layout
    // event's redundant render of a list that is about to be dismissed.
    const request=accepting={cancelled:false};
    const warning=menu.querySelector('.add-error');
    warning.hidden=true;
    let status,focus;
    try {
      if (mode==='hidden') X.layout.add([...ticked],under);
      else {
        const work=X.layout.addRoutes(under,ticked,group,()=>request.cancelled);
        if (work) {
          clearList();
          for (const child of menu.children) child.inert=true;
          status=document.createElement('div');
          status.className='add-progress';
          status.innerHTML='<span role="status">Adding violins…</span><button type="button" class="text-btn small" data-do="cancel">Cancel</button>';
          menu.append(status);
          status.querySelector('button').focus({preventScroll:true});
          await work;
        }
      }
      if (!request.cancelled) {accepting=null;closeAdd();}
    } catch (error) {
      if (request.cancelled) return;
      // Changing scope can make two previously valid picks collide.
      // Keep the selection and let the reader narrow it in place.
      warning.hidden=false;
      warning.firstElementChild.textContent=error.span ?
        'Two phases would claim “'+error.span+'”. Uncheck a path or choose another parent.' : error.message;
      const find=warning.querySelector('button');
      find.hidden=!error.span;
      if (error.span) {find.dataset.name=error.span;focus=find;}
    } finally {
      accepting=null;
      if (status && !menu.hidden) {
        status.remove();
        for (const child of menu.children) child.inert=false;
        renderList(false);
        focus ||= menu.querySelector('[data-do=add]');
      }
      focus?.focus({preventScroll:true});
    }
  }
  function openAdd(id, rect, what, ancestors = null) {
    if (accepting) return;
    if (!menu.hidden) closeAdd();
    delete menu.dataset.ancestors;
    if (ancestors) menu.dataset.ancestors = JSON.stringify(ancestors);
    under = id===X.ROOT ? X.layout.rootKey() : id;
    query = '';
    spanPicks.clear(); hiddenPicks.clear();
    graphZoom=1;
    expanded.clear();collapsedMatches.clear();
    pickerSide='left';
    mode = what === 'hidden' ? 'hidden' : spanView;
    ticked = mode==='hidden' ? hiddenPicks : spanPicks;
    menu.innerHTML =
      '<div class="add-head"></div><div class="add-list"><div class="add-columns"></div><div class="add-rows"></div></div>'+
      '<div class="add-error" hidden><span role="alert"></span><button type="button" class="text-btn small" data-do="find-conflict">Find paths</button></div>'+
      '<div class="add-foot"></div>'+
      '<div class="add-progress add-status" role="status" hidden>Preparing call paths…</div>';
    at = {rect,trigger:document.activeElement};
    menu.hidden = false;
    renderHead();
    syncSelection();
    renderList();
    menu.querySelector('[data-filter]').focus({ preventScroll: true });
  }
  function focusFilter() {
    if (menu.hidden) return false;
    const filter=menu.querySelector('[data-filter]');
    filter.focus({preventScroll:true});filter.select();
    return true;
  }
  function openHidden(ids, rect) {
    closeAdd();
    if (ids.length === 1) { X.layout.unskip(ids[0]); return; }
    if (ids.length) openAdd(X.layout.modelParent(ids[0]), rect, 'hidden', ids);
  }
  function placeAdd() {
    if (!at || menu.hidden) return;
    const {rect}=at, stage=$('stage').getBoundingClientRect();
    const below=stage.bottom-rect.bottom-18, above=rect.top-stage.top-18;
    const up=below<320 && above>below;
    // On a short display, overlap the trigger to keep the rows usable.
    const h=Math.round(Math.min(440,stage.height-24,Math.max(320,up ? above : below)));
    menu.style.height=h+'px';
    const w=menu.offsetWidth;
    const left = clamp(rect.left - stage.left - 20, 12, Math.max(12, stage.width - w - 12)),
      top = clamp(
        up ? rect.top - stage.top - 6 - h : rect.bottom - stage.top + 6,
        12,
        Math.max(12, stage.height - h - 12),
      );
    menu.style.transform = `translate(${Math.round(left)}px,${Math.round(top)}px)`;
  }
  function renderHead() {
    const modes=menu.dataset.ancestors ? '' : `<div class="seg add-mode" role="group" aria-label="Picker view"><button type="button" data-mode="flame" aria-pressed="${mode === 'flame'}">Flame graph</button><button type="button" data-mode="spans" aria-pressed="${mode === 'spans'}">Tree</button><button type="button" data-mode="hidden" aria-pressed="${mode === 'hidden'}">Hidden</button></div>`;
    const sides=['left','right'].map(side=>`<button type="button" data-picker-side="${side}">${X.glyph(side,X.T[side])}<span></span></button>`).join('');
    menu.querySelector('.add-head').innerHTML = modes+
      '<div class="seg picker-sides" role="group" aria-label="Browse call paths" hidden>'+sides+'</div>'+
      '<button type="button" class="quiet-btn" data-do="close" title="Close (Esc)" aria-label="Close picker">'+X.icon('x',15)+'</button>'+
      `<input data-filter type="search" autocomplete="off" spellcheck="false" placeholder="${menu.dataset.ancestors ? 'Find hidden parents' : 'Find in ' + esc(X.layout.label(under))}" aria-label="${mode === 'hidden' ? 'Find hidden items' : 'Find a span'}" value="${esc(query)}">`;
  }
  function syncPickerSide() {
    const names={left:X.sideNames('left'),right:X.sideNames('right')};
    if(!names[pickerSide]) pickerSide=names.left ? 'left' : names.right ? 'right' : null;
    const group=menu.querySelector('.picker-sides');
    group.hidden=mode==='hidden' || !names.left || !names.right;
    if(!group.hidden) for(const button of group.children) {
      const side=button.dataset.pickerSide, label=names[side];
      button.setAttribute('aria-pressed',side===pickerSide);
      button.title=(side==='left' ? 'Left' : 'Right')+' · '+label;
      button.setAttribute('aria-label',button.title);
      button.querySelector('span').textContent=label;
    }
  }
  function closeAdd(restoreFocus=false) {
    if (menu.hidden) return false;
    // The staged edit may still be iterating the checked paths.
    cancelAdd();
    clearList();
    menu.hidden = true;
    delete menu.dataset.ancestors;
    under = null;
    menu.replaceChildren();
    spanPicks.clear();hiddenPicks.clear();
    if (restoreFocus) at?.trigger?.focus({preventScroll:true});
    at=null;
    return true;
  }
  function clearPreview() {
    clearTimeout(hover?.timer);
    hover=null;
    highlightedPaths.clear();
    X.edit.highlight([]);
  }
  function showPreview(route) {
    if ((hover?.route ?? null)===route) return;
    clearPreview();
    menu.querySelectorAll('.path-match').forEach(el=>el.classList.remove('path-match'));
    if (route===null) return;
    const row=(graph || table)?.mounted.get(route);
    if(!row?.match || (!row.pick && !row.addedId)) return;
    const existing=!row.pick && row.addedId;
    if (existing===X.layout.rootKey()) return;
    const request=hover={route};
    // Let the pointer settle before simulating a removal or duplicating
    // the table's unfinished preview as rows scroll past it.
    if (existing || table?.busy) request.timer=setTimeout(()=>previewTransfers(request,row,existing),160);
    else previewTransfers(request,row);
  }
  async function previewTransfers(request,row,existing) {
    const author=X.layout.author;
    const steps=existing ? author.previewSteps(X.layout.modelParent(existing),existing,true) : author.previewSteps(under,row.name);
    const p=await X.tasks.prepare(steps,()=>hover!==request);
    if(hover!==request || p.error)return;
    highlightedPaths=new Set(p.routes);
    for(const el of menu.querySelectorAll('[data-route]'))
      el.classList.toggle('path-match',highlightedPaths.has(Number(el.dataset.route)));
    const transfers=pickerSide ? p.transfers.filter(m=>m.ms[pickerSide==='left' ? 0 : 1]>0) : p.transfers;
    X.edit.highlight(transfers.map(m=>m.owner),!!existing);
  }
  function renderColumns() {
    const head=menu.querySelector('.add-columns');
    head.hidden=mode==='hidden' || (mode==='spans' && !pickerSide);
    if (head.hidden) return;
    if (mode==='spans') {
      const unit={ms:'time', share:'share of unit', parent:'share of parent'}[X.S.mode];
      head.innerHTML='<span>'+esc(X.S.stat[0].toUpperCase()+X.S.stat.slice(1)+' '+unit)+'</span>'+
        '<div class="picker-pair"><span title="Recorded time on this call path inside the selected parent">In parent</span>'+
        '<span title="Time for this span name if added on its own">In violin</span></div>';
    } else {
      head.innerHTML='<span class="picker-key" title="Phase colors show assigned time. Pinch or Ctrl+wheel to zoom. Drag to pan. Alt-click a span or press F to fit it.">Phase coverage</span>'+
        '<div class="picker-zoom">'+[.5,0,2].map(factor=>{
          const label=factor===2 ? 'Zoom in' : factor===0 ? 'Fit graph' : 'Zoom out';
          return `<button type="button" class="quiet-btn small" data-graph-zoom="${factor}" aria-label="${label}" title="${label}"${(factor===2 ? graphZoom>=256 : graphZoom<=1) ? ' disabled' : ''}>${X.icon(factor===2?'plus':factor===0?'maximize-2':'minus',13)}</button>`;
        }).join('')+'</div>';
    }
  }

  // Timing tables and the unfiltered flame graph can take several frames.
  // Read the latest input only once they are ready, then replace any
  // unfinished search when the user types again.
  function* listSteps(job,list) {
    const side=job.side==='right' ? 1 : 0;
    const scope=yield* job.author.preparePicker(job.parent,job.mode==='spans' && !!job.side);
    if (job.mode==='flame') {
      const chart=yield* X.pickerFlameSteps(scope,side);
      job.query=query;
      return {graph:yield* X.pickerPlotSteps(list,chart,query,ticked)};
    }
    job.query=query;
    const forest=yield* scope.forestSteps(side,query);
    const matches=!!query.trim();
    const rows=yield* forest.rowSteps(matches ? collapsedMatches : expanded);
    // Let a broad search yield before mounting and measuring the first rows.
    yield;
    return {rows,reveal:job.reset && matches};
  }
  function busy(list,value) {
    list.inert=menu.querySelector('.add-foot').inert=value;
    list.setAttribute('aria-busy',String(value));
    menu.querySelector('.add-status').hidden=!value;
  }
  async function prepareList(job,list) {
    preparing=job;
    const steps=listSteps(job,list);
    let result;
    try {
      const first=X.tasks.batch(steps);
      if (first.done) result=first.value;
      else {
        busy(list,true);
        result=await X.tasks.prepare(steps,()=>preparing!==job,first);
      }
    } catch (error) {
      if (preparing!==job) return;
      preparing=null;
      busy(list,false);
      menu.querySelector('.add-foot').inert=true;
      list.querySelector('.add-columns').hidden=true;
      list.querySelector('.add-rows').textContent='Could not prepare paths. '+error.message;
      return;
    }
    if (preparing!==job) return;
    preparing=null;
    busy(list,false);
    graph=result.graph;
    if (graph) {
      list.onscroll=graph.paint;
      selectable=graph.resize(graphZoom,list.scrollLeft,job.reset);
    } else {
      selectable=result.rows.selectable;
      showTable(list,result.rows,job.author,result.reveal);
      if (job.focus!==undefined && (document.activeElement===document.body || list.contains(document.activeElement)))
        menu.querySelector('[data-branch="'+job.focus+'"]')?.focus({preventScroll:true});
    }
    syncSelection();
  }
  function renderList(reset=true,focus) {
    if(menu.hidden || under===null || accepting)return;
    if (under!==X.ROOT2 && under!==X.layout.rootKey() && !X.layout.modelParent(under)) {closeAdd();return;}
    const list=menu.querySelector('.add-list');
    syncPickerSide();
    if(reset){list.scrollTop=0;list.scrollLeft=0;}
    menu.classList.toggle('picker-values',mode==='spans' && !!pickerSide);
    menu.classList.toggle('picker-graph',mode==='flame');
    menu.style.setProperty('--picker-side',pickerSide==='right' ? 'var(--right)' : 'var(--left)');
    renderColumns();
    placeAdd();
    const author=mode==='hidden' ? null : X.layout.author;
    if (preparing && preparing.author===author && preparing.parent===under &&
        preparing.mode===mode && preparing.side===pickerSide && preparing.query===undefined) {
      preparing.reset ||= reset;
      return;
    }
    clearList();
    if (author) {
      prepareList({author,parent:under,side:pickerSide,mode,reset,focus},list);
      return;
    }
    busy(list,false);
    const rows=menu.dataset.ancestors ? JSON.parse(menu.dataset.ancestors)
      .filter(id=>X.layout.label(id).toLowerCase().includes(query.toLowerCase()))
      .map(id=>({id,label:X.layout.label(id)})) : X.layout.hiddenCandidates(under,query);
    selectable=rows.map(r=>r.id);
    showTable(list,rows);
    syncSelection();
  }
  function showTable(list,rows,author,reveal) {
    table=X.pickerTable(list,rows,{author,reveal,ticked,query,parent:under,sideName:pickerSide,
      highlighted:route=>highlightedPaths.has(route)});
    list.onscroll=table.paint;
    table.paint();
  }
  function clearList() {
    // A native scroll can arrive after a new search or Escape.
    menu.querySelector('.add-list').onscroll=null;
    preparing=null;
    table?.cancel();
    clearPreview();
    graph=table=null;
    selectable=[];
  }
  function fitSlab(slab) {
    const list=menu.querySelector('.add-list'), width=slab.offsetWidth, route=slab.dataset.route;
    if (!width) return;
    const center=(slab.offsetLeft+width/2)/graphZoom;
    zoomGraph(graphZoom*(list.clientWidth-10)/width);
    list.scrollLeft=center*graphZoom-list.clientWidth/2;
    graph.paint();
    menu.querySelector('[data-slab][data-route="'+route+'"]')?.focus({preventScroll:true});
  }
  function zoomGraph(value,clientX) {
    if (!graph) return;
    const list=menu.querySelector('.add-list');
    const anchor=clientX==null ? list.clientWidth/2 : clamp(clientX-list.getBoundingClientRect().left,0,list.clientWidth);
    const at=(list.scrollLeft+anchor)/graphZoom;
    graphZoom=clamp(value,1,256);
    selectable=graph.resize(graphZoom,at*graphZoom-anchor);
    for (const button of menu.querySelectorAll('[data-graph-zoom]'))
      button.disabled=Number(button.dataset.graphZoom)===2 ? graphZoom>=256 : graphZoom<=1;
    syncSelection();
  }
  function syncSelection(changed=false) {
    if (changed) graph?.refresh();
    const foot=menu.querySelector('.add-foot');
    if (!foot.firstChild) foot.innerHTML='<label class="picker-all"><input type="checkbox" data-all>All shown</label>'+
      '<span class="add-count" aria-live="polite"></span><button type="button" class="quiet-btn small" data-do="clear" aria-label="Clear selection" title="Clear selection across searches and sides">'+X.icon('x',13)+'</button>'+
      '<button type="button" class="text-btn small" data-do="one">Group</button>'+
      '<button type="button" class="text-btn small primary" data-do="add">Add</button>';
    for (const box of menu.querySelectorAll('[data-id]')) {
      const id=mode==='hidden' ? box.dataset.id : Number(box.closest('[data-route]').dataset.route);
      box.checked=ticked.has(id);
    }
    for (const slab of menu.querySelectorAll('[data-slab]'))
      slab.setAttribute('aria-pressed',String(ticked.has(Number(slab.dataset.route))));
    const all=foot.querySelector('[data-all]');
    let picked=0;
    if (ticked.size) for (const id of selectable) if (ticked.has(id)) picked++;
    all.disabled=!selectable.length;
    all.checked=picked>0 && picked===selectable.length;
    all.indeterminate=picked>0 && !all.checked;
    foot.querySelector('.add-count').textContent=ticked.size ? ticked.size+' selected' : '';
    foot.querySelector('[data-do=clear]').hidden=!ticked.size;
    const add=foot.querySelector('[data-do=add]'), group=foot.querySelector('[data-do=one]');
    add.disabled=!ticked.size;
    add.textContent=mode==='hidden' ? 'Reveal' : 'Add';
    group.hidden=mode==='hidden';
    group.disabled=ticked.size<2;
  }
  X.picker = {
    init, openAdd, openHidden, renderList, closeAdd, cancelAdd, focusFilter,
    get adding() { return !!accepting; },
    get preparing() { return !!preparing || !!table?.busy; },
    get open() { return !!menu && !menu.hidden; },
  };
})();
