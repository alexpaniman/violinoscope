// Tree edits: name selectors, hidden configured nodes, grouping and movement.
(function () {
  'use strict';
  const X = window.TX,
    { $, esc, clamp } = X;
  let menu,
    bar,
    hideBtn,
    controls,
    ghost,
    under = null,
    query = '',
    ticked,
    rows = [],
    mode = 'spans',
    at = null;
  const expanded = new Set(), collapsedMatches = new Set(), spanPicks = new Set(), hiddenPicks = new Set();
  let graphZoom=1, spanView='spans', graph=null, rowWindow=null, accepting=null, preparing=null;
  let highlightedPaths = new Set();
  let hover = null, selectable = [], pickerSide = null;
  X.picked = new Set();
  const safely = (fn) => {
    try {
      return fn();
    } catch (error) {
      X.toast(error.message);
    }
  };
  function init() {
    menu = $('v-add');
    bar = $('v-merge');
    hideBtn = $('v-hide');
    controls = document.createElement('div');
    controls.className = 'tree-actions';
    controls.id = 'v-actions';
    controls.hidden = true;
    hideBtn.replaceWith(controls);
    controls.appendChild(hideBtn);
    hideBtn.hidden = false;
    controls.insertAdjacentHTML(
      'afterbegin',
      `<button type="button" class="quiet-btn" data-hide-node title="Hide, keeping its share" aria-label="Hide violin">${X.visibilityIcon(true)}</button>`,
    );
    ghost = document.createElement('div');
    ghost.className = 'lift-ghost';
    ghost.hidden = true;
    $('violins').appendChild(ghost);
    let pan=null, pinch=null, suppressClick=false;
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
      if (mode!=='flame' || e.button!==0 || !e.target.closest('.picker-plot')) return;
      const list=menu.querySelector('.add-list');
      if (e.pointerType==='touch') {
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
      if(row && !pan?.moved) showPreview(Number(row.dataset.route));
    };
    menu.onchange = (e) => {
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
      const slab=graph?.hitTarget(e);
      if (slab && e.altKey) {fitSlab(slab);return;}
      if (slab && slab.getAttribute('aria-disabled')!=='true') {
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
      if (action==='add' || action==='one') accept(action==='one');
    };
    menu.onkeydown = (e) => {
      if (e.key === 'Escape') {
        if (!cancelAdd()) closeAdd(true);
        e.stopPropagation();
      }
    };
    controls.onclick = (e) => {
      if (!e.target.closest('button')) return;
      const id = hideBtn.dataset.id;
      showHide(null, true);
      safely(() => (e.target.closest('[data-hide-node]') ? X.layout.hide(id) : X.layout.remove([id])));
    };
    bar.onclick = (e) => {
      const action = e.target.closest('[data-do]')?.dataset.do;
      if (action === 'merge')
        safely(() => {
          X.layout.merge([...X.picked], bar.querySelector('[data-name]').value);
          clearPicked();
        });
      else if (action === 'earlier' || action === 'later') {
        const to = siblingStep(action);
        if (to) {
          safely(() => X.layout.dropSelection(X.picked,to.parent,to.before));
          const next = bar.querySelector(`[data-do="${action}"]:enabled`) || bar.querySelector('[data-do]:enabled');
          next?.focus();
        }
      } else if (action === 'remove') removePicked();
      else if (action === 'cancel') clearPicked();
    };
    X.on('layout', () => {
      controls.hidden = true;
      for (const id of [...X.picked]) if (!X.layout.shown(id)) X.picked.delete(id);
      syncBar();
    });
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
    let status;
    try {
      if (mode==='hidden') X.layout.add([...ticked],under);
      else {
        const work=X.layout.addRoutes(under,ticked,group,()=>request.cancelled);
        if (work) {
          for (const child of menu.children) child.inert=true;
          status=document.createElement('div');
          status.className='add-progress';
          status.innerHTML='<span role="status">Adding violins…</span><button type="button" class="text-btn small" data-do="cancel">Cancel</button>';
          menu.append(status);
          status.querySelector('button').focus({preventScroll:true});
          await work;
        }
      }
      if (!request.cancelled) closeAdd();
    } catch (error) {
      X.toast(error.message);
    } finally {
      accepting=null;
      if (status && !menu.hidden) {
        status.remove();
        for (const child of menu.children) child.inert=false;
        renderList(false);
        menu.querySelector('[data-do=add]')?.focus({preventScroll:true});
      }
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
      '<div class="add-head"></div><div class="add-list"><div class="add-columns"></div><div class="add-rows"></div></div><div class="add-foot"></div>'+
      '<div class="add-progress add-status" role="status" hidden>Preparing call paths…</div>';
    at = {rect,trigger:document.activeElement};
    menu.hidden = false;
    renderHead();
    syncSelection();
    renderList();
    menu.querySelector('[data-filter]').focus({ preventScroll: true });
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
    const modes=menu.dataset.ancestors ? '' : `<div class="seg add-mode" role="group" aria-label="Picker view"><button type="button" data-mode="spans" aria-pressed="${mode === 'spans'}">Tree</button><button type="button" data-mode="flame" aria-pressed="${mode === 'flame'}">Flame graph</button><button type="button" data-mode="hidden" aria-pressed="${mode === 'hidden'}">Hidden</button></div>`;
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
    hover=null;
    preparing=null;
    // A search result can queue a native scroll just before Escape.
    // Detach its handler before removing the rows or opening another list.
    menu.querySelector('.add-list').onscroll=null;
    menu.hidden = true;
    highlight([]);
    delete menu.dataset.ancestors;
    under = null;
    rows=[];graph=rowWindow=null;selectable=[];
    menu.replaceChildren();
    spanPicks.clear();hiddenPicks.clear();highlightedPaths.clear();
    if (restoreFocus) at?.trigger?.focus({preventScroll:true});
    at=null;
    return true;
  }
  function sideHeads() {
    return ['left','right'].map(side=>'<span>'+X.glyph(side,X.T[side],side+' · '+(X.sideNames(side)||'No dataset'))+'</span>').join('');
  }
  function cells(values) {
    return [0,1].map(i=>'<span class="pct">'+(Number.isFinite(values?.[i]) ?
      X.phaseStats.format(values[i],X.S.mode) : '—')+'</span>').join('');
  }
  function highlight(ids, returns=false) {
    const cols=X.violins.G?.p.cols || [], owners=new Set(ids), ancestors=new Set();
    for(const owner of owners)
      for(let p=X.layout.modelParent(owner);p && p!==X.ROOT2;p=X.layout.modelParent(p)) ancestors.add(p);
    for(const el of $('violins').querySelectorAll('.hit[data-col]')) {
      const col=cols[Number(el.dataset.col)], id=col?.root ? X.layout.rootKey() : col?.id;
      const mark=el.querySelector('.transfer-direction');
      const direction=owners.has(id) ? (returns ? '←' : '→') : ancestors.has(id) ? '↳' : '';
      if (mark && mark.textContent!==direction) mark.textContent=direction;
    }
  }
  function removalTable(preview) {
    if(!preview.transfers.length)return '';
    const body=preview.transfers.map(m=>{
      const names=[m.label];
      for(let p=X.layout.modelParent(m.owner);p && p!==X.layout.rootKey() && p!==X.ROOT2;p=X.layout.modelParent(p))
        names.unshift(X.layout.label(p));
      const path=names.map(esc).join(' <span aria-hidden="true">›</span> ');
      const values=preview.display(X.S.mode,X.S.stat,m.owner);
      return '<div class="transfer-row"><span title="'+esc(preview.phase+' → '+m.label)+'">→ '+path+'</span>'+cells(values)+'</div>';
    }).join('');
    return '<div class="transfer-row"><span>Removing returns time to</span>'+sideHeads()+'</div>'+body;
  }
  async function showPreview(route) {
    if(hover?.route===route)return;
    const request=hover={route};
    highlightedPaths.clear();
    const row=graph ? graph.mounted.get(route) : rowWindow?.items.find(r=>r.route===route);
    highlight([]);
    menu.querySelectorAll('.path-match').forEach(el=>el.classList.remove('path-match'));
    if(!row?.match || (!row.pick && !row.addedId)) return;
    const existing=!row.pick && row.addedId;
    if (existing===X.layout.rootKey()) return;
    const author=X.layout.author;
    const steps=existing ? author.previewSteps(X.layout.modelParent(existing),existing,true) : author.previewSteps(under,row.name);
    const p=await X.tasks.prepare(steps,()=>hover!==request);
    if(hover!==request || p.error)return;
    highlightedPaths=new Set(p.routes);
    for(const el of menu.querySelectorAll('[data-route]'))
      el.classList.toggle('path-match',highlightedPaths.has(Number(el.dataset.route)));
    const transfers=pickerSide ? p.transfers.filter(m=>m.ms[pickerSide==='left' ? 0 : 1]>0) : p.transfers;
    highlight(transfers.map(m=>m.owner),!!existing);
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
      const bars=yield* X.pickerFlameSteps(scope,side);
      job.query=query;
      return {graph:yield* X.pickerPlotSteps(list,bars,query,ticked)};
    }
    job.query=query;
    const forest=yield* scope.forestSteps(side,query);
    const matches=!!query.trim();
    const rows=yield* forest.rowSteps(matches ? collapsedMatches : expanded);
    return {rows,window:yield* windowSteps(rows,list,job.reset && matches)};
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
      rows=result.rows;
      selectable=rows.selectable;
      showWindow(list,result.window);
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
    preparing=null;
    list.onscroll=null;
    hover=null;
    highlightedPaths.clear();
    highlight([]);
    graph=rowWindow=null;
    selectable=rows=[];
    if (author) {
      prepareList({author,parent:under,side:pickerSide,mode,reset,focus},list);
      return;
    }
    busy(list,false);
    rows=menu.dataset.ancestors ? JSON.parse(menu.dataset.ancestors)
      .filter(id=>X.layout.label(id).toLowerCase().includes(query.toLowerCase()))
      .map(id=>({id,label:X.layout.label(id)})) : X.layout.hiddenCandidates(under,query);
    selectable=rows.map(r=>r.id);
    showWindow(list,X.tasks.finish(windowSteps(rows,list)));
    syncSelection();
  }
  function showWindow(list,frame) {
    if (!frame) return;
    rowWindow=frame;
    list.querySelector('.add-rows').innerHTML=frame.html;
    if (frame.scroll!==undefined) list.scrollTop=frame.scroll;
    list.onscroll=()=>showWindow(list,X.tasks.finish(windowSteps(rows,list)));
  }
  function* windowSteps(rows,list,search=false) {
    const height=28;
    const headHeight=menu.querySelector('.add-columns').offsetHeight;
    const rail=X.rows.rail(rows.length,height,(list.clientHeight||320)-headHeight);
    // A match can sit dozens of frames below its first visible ancestor.
    // Reveal the first eligible result while preserving as much caller
    // context as fits. Subsequent scrolls are entirely user controlled.
    let scroll=list.scrollTop;
    if (search && rows.first!==undefined) scroll=rail.reveal(rows.first,0);
    const {first:start,end,top,bottom}=rail.frame(scroll);
    // Revealing a search result also sends a native scroll event. Keep
    // the same inputs and focus when the visible rows did not change.
    if (rowWindow && start===rowWindow.start && end===rowWindow.end && top===rowWindow.top) return;
    const items=rows.slice(start,end);
    const spacer=pixels=>'<div style="height:'+pixels+'px"></div>';
    const check=(id,key)=>id?'<input type="checkbox" data-id="'+esc(id)+'"'+(ticked.has(key)?' checked':'')+'>':'<span></span>';
    const author=mode==='spans' ? X.layout.author : null;
    function* treeRow(r) {
      // Search keeps ancestors for orientation. Only matching rows can
      // be added, so limit the timing previews to those rows as well.
      const show=r.match && !!pickerSide;
      const preview=show && r.pick ? yield* author.previewSteps(under,r.name) : null;
      const {mode,stat}=X.S;
      const current=r.match && !r.pick && r.addedId;
      const violin=show && current ? author.current(X.layout.parentOf(current) ?? X.ROOT2,current,mode,stat) : preview?.display?.(mode,stat);
      const recorded=show && author.recorded(under,r,mode,stat);
      const fold=r.hasChildren ? '<button type="button" class="quiet-btn" data-branch="'+r.route+'" aria-expanded="'+r.open+
        '" aria-label="'+esc((r.open?'Collapse ':'Expand ')+r.label)+'">'+X.icon(r.open?'chevron-down':'chevron-right',12)+'</button>':'<span></span>';
      const pick=r.match && r.pick && window.ViolinTree.pick(r.name);
      const added=r.addedId ? '<small class="picker-added" title="'+esc('Already added under '+
        X.layout.label(X.layout.modelParent(r.addedId) || under))+'">'+(current ? 'Added' : 'In layout')+'</small>' : '';
      const box=current ? '<input type="checkbox" checked disabled aria-label="'+
        esc(r.label+' already added')+'">' : check(pick,r.route);
      const value=v=>Number.isFinite(v) ? X.phaseStats.format(v,mode) : '—';
      const i=pickerSide==='right' ? 1 : 0;
      const retained=preview?.retained.filter(m=>m.ms[i]>0).map(m=>m.label);
      const hint=retained?.length ? ' title="'+esc('Time stays in '+retained.join(', '))+'"' : '';
      const pair=show ? '<div class="picker-pair"><span class="pct">'+value(recorded[i])+
        '</span><span class="pct"'+hint+'>'+value(violin?.[i])+'</span></div>' : '';
      return '<div class="add-row tree-row'+(r.match?'':' caller')+(highlightedPaths.has(r.route)?' path-match':'')+'" data-route="'+r.route+'" style="--depth:'+r.depth+'">'+
        '<div class="picker-name">'+fold+'<label>'+box+'<span class="nm" title="'+esc((r.match && r.conflict) || preview?.error || r.label)+'">'+esc(r.label)+
        '</span>'+added+'</label></div>'+pair+'</div>';
    }
    const lines=[];
    for (const r of items) {
      lines.push(mode==='spans' ? yield* treeRow(r) :
        '<label class="add-row">'+check(r.id,r.id)+'<span class="nm">'+esc(r.label)+'</span><span class="pct">'+(Number.isFinite(r.share)?X.fmtPct(r.share):'')+'</span></label>');
      yield;
    }
    const html=rows.length ? spacer(top)+lines.join('')+spacer(bottom) :
      '<p class="add-none">'+(query?'No matches':mode==='hidden'?'Nothing hidden here':'No further spans in this scope')+'</p>';
    return {start,end,top,items,html,scroll:search ? scroll : undefined};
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
      '<span class="add-count" aria-live="polite"></span><button type="button" class="text-btn small" data-do="one">Group</button>'+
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
    const add=foot.querySelector('[data-do=add]'), group=foot.querySelector('[data-do=one]');
    add.disabled=!ticked.size;
    add.textContent=mode==='hidden' ? 'Reveal' : 'Add';
    group.hidden=mode==='hidden';
    group.disabled=ticked.size<2;
  }
  function pick(id) {
    if (X.layout.isRest(id)) return;
    if (X.picked.has(id)) X.picked.delete(id);
    else X.picked.add(id);
    syncBar();
    X.violins.invalidate();
    X.render();
  }
  function siblingStep(direction) {
    const ids = X.layout.selectionRoots(X.picked), parent = X.layout.modelParent(ids[0]);
    if (ids.length < 2 || !ids.every(id => X.layout.modelParent(id) === parent)) return null;
    const order = X.layout.displayOrder(parent).filter(id => X.layout.shown(id));
    const at = direction === 'earlier' ? order.indexOf(ids[0])-1 : order.indexOf(ids.at(-1))+1;
    if (at < 0 || at >= order.length) return null;
    return {parent,before:order[direction === 'earlier' ? at : at+1] ?? null};
  }
  function syncBar() {
    const ids = [...X.picked];
    if (!ids.length) {
      bar.hidden = true;
      return;
    }
    const steps = ids.length < 2 ? '' : ['earlier','later'].map(action => {
      const label = 'Move selected phases ' + action;
      return `<button class="quiet-btn step-${action}" data-do="${action}" aria-label="${label}" title="${label}"${siblingStep(action) ? '' : ' disabled'}>${X.icon('chevron-right',14)}</button>`;
    }).join('');
    bar.innerHTML = `<span title="Drag a selected phase to move the selection">${ids.length} selected</span>${steps}<input data-name aria-label="Group name" value="${esc(X.layout.suggestName(ids))}"><button class="text-btn small" data-do="merge">Group</button><button class="text-btn small" data-do="remove">Delete</button><button class="quiet-btn" data-do="cancel" aria-label="Clear selection">×</button>`;
    bar.hidden = false;
  }
  function removePicked() {
    const ids = [...X.picked];
    safely(() => X.layout.remove(ids));
    clearPicked();
  }
  function clearPicked() {
    if (!X.picked.size) return false;
    X.picked.clear();
    syncBar();
    X.violins.invalidate();
    X.render();
    return true;
  }
  function showHide(at, force = false) {
    if (!at) {
      if (force || !controls.matches(':hover')) controls.hidden = true;
      return;
    }
    hideBtn.dataset.id = at.id;
    hideBtn.title = X.layout.lifts(at.id) ? 'Dissolve group; keep its base members' : 'Delete this subtree';
    hideBtn.setAttribute('aria-label', `Delete ${at.label}`);
    hideBtn.hidden = X.layout.isRest(at.id);
    controls.hidden = false;
    controls.style.transform = `translate(${Math.round(at.x - controls.offsetWidth / 2)}px,${Math.round(at.y - controls.offsetHeight)}px)`;
  }
  function showLift(name, px, py, onto, say) {
    if (name === null) {
      ghost.hidden = true;
      return;
    }
    ghost.innerHTML = `<b>${esc(name)}</b><span>${esc(say || 'Choose a destination')}</span>`;
    ghost.classList.toggle('off', onto === null && !say);
    ghost.style.transform = `translate(${Math.round(px + 14)}px,${Math.round(py + 12)}px)`;
    ghost.hidden = false;
  }
  function rename(id) {
    const at = X.violins.nameAt(id);
    if (!at) return;
    const input = document.createElement('input');
    input.className = 'name-edit';
    input.value = X.layout.label(id);
    input.spellcheck = false;
    input.autocomplete = 'off';
    input.setAttribute('aria-label', `New name for ${X.layout.label(id)}`);
    input.style.fontSize = `${at.size * at.z}px`;
    input.style.width = `${Math.round(Math.max(at.len + 48, 180) * at.z)}px`;
    input.style.transform = `translate(${Math.round(at.x)}px, ${Math.round(at.y)}px) rotate(${at.deg}deg) translate(-100%, -5px)`;
    let keep = true;
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        input.blur();
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        keep = false;
        input.blur();
      }
    });
    input.addEventListener('blur', () => {
      input.remove();
      if (keep && input.value.trim() !== X.layout.label(id)) X.layout.rename(id, input.value);
    });
    $('violins').appendChild(input);
    input.focus({ preventScroll: true });
    input.select();
  }

  X.edit = {
    init,
    openAdd,
    renderList,
    removalTable,
    highlight,
    openHidden,
    closeAdd,
    cancelAdd,
    get adding() { return !!accepting; },
    get preparing() { return !!preparing; },
    pick,
    clearPicked,
    removePicked,
    showHide,
    showLift,
    rename,
    get open() {
      return !!menu && !menu.hidden;
    },
  };
})();
