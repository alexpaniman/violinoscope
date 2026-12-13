// Edit the shared path tree. A draft can contain several gestures before the report is reindexed.
(function () {
  'use strict';
  const X=window.TX, {$,esc,clamp}=X, M=X.setupModel, P=X.flamePaint;
  const key=JSON.stringify, presence=['','Left','Right','Both'];
  const display=path=>path.map(s=>s.replaceAll('\\','\\\\').replaceAll('/','\\/')).join(' / ');
  let saved=null,draft=null,roles='',review,graph,selection=[],win=[0,1];
  let dirty=false,busy=false,extend=false,drag=null,suppressClick=false,focusPath=null;
  let drawn=null,drawWindow='',drawView='',drawTheme=null,listed=null;
  const searches=new Map();
  const history=[];
  function status() {
    if (!X.layout.ready) return;
    const active=X.alignment.spec, fills=X.viewKey();
    if (X.S.view!=='setup') {cancelDrag();X.setupPicker.close();}
    if (!busy && active!==saved) {saved=draft=active;history.length=0;dirty=false;invalidate();}
    if (fills!==roles) {
      cancelDrag();X.setupPicker.close();roles=fills;win=[0,1];selection=[];focusPath=null;extend=false;note('');
      $('setup-find').value='';$('setup-custom').hidden=true;invalidate();
    }
    if (!review) review=X.alignment.review(draft,X.S.side,X.S.range);
    const tab=$('open-setup'), badge=$('setup-badge');
    tab.disabled=false;badge.hidden=!dirty && !review.unmatched;
    badge.textContent=dirty?'•':String(review.unmatched);
    tab.setAttribute('aria-label','Setup');
    tab.title=dirty?'Setup has unapplied rules':review.unmatched+' unmatched paths in the selected fills';
  }
  function invalidate() {review=graph=listed=null;}
  function model() {
    status();
    if (!graph && review) graph=M.graph(review);
    return graph;
  }
  const note=message=>{$('setup-hint').textContent=message;};
  const leaf=()=>selection.at(-1);
  function stage(next,path,message) {
    if (busy || key(next)===key(draft)) return;
    history.push({config:draft,path:leaf()?.path,win,roles});
    restore(next,path);note(message);
  }
  function restore(next,path,previous) {
    cancelDrag();X.setupPicker.close();
    $('setup-find').value='';
    draft=next;dirty=key(next)!==key(saved);invalidate();model();
    const n=path && graph.byPath.get(key(path));
    $('setup-custom').hidden=true;selection=n && n.depth>0 ? [n] : [];extend=false;
    focusPath=n?.id;
    if (previous) win=previous;
    else if (n) reveal(n);
    else win=[0,1];
    render();X.nav.draw();
    if (n) scrollToFrame(n);
  }
  function undo() {
    if (busy || !history.length) return;
    const edit=history.pop();restore(edit.config,edit.path,edit.roles===roles && edit.win);
    note(dirty?'Edit undone. Apply rules to update all views.':'Edit undone.');
  }
  async function apply() {
    if (busy || !dirty) return;
    busy=true;controls();note('Updating all report views…');
    try {
      await X.alignment.apply(draft);
      saved=draft;dirty=false;listed=null;note('Rules applied to all report views.');
    } catch (e) {note(e.message);}
    finally {busy=false;render();}
  }
  function setWindow(a,b) {
    cancelDrag();X.setupPicker.close();
    win=bounds(a,b-a);frames();X.nav.draw();
  }
  function bounds(a,width) {
    const span=clamp(width,1e-12,1), left=clamp(a,0,1-span);
    return [left,left+span];
  }
  function reveal(n) {
    const bar=graph.bars.get(n.id);
    if (!bar) return;
    const width=$('setup-frames').clientWidth, [a,b]=win;
    const visible=Math.min(b,bar.x1)-Math.max(a,bar.x0);
    if (visible*width/(b-a)>=Math.min(144,width/2)) return;
    const span=(bar.x1-bar.x0)*Math.max(1.5,width/200);
    win=bounds((bar.x0+bar.x1-span)/2,span);
  }
  function scrollToFrame(n,focus=false) {
    const el=$('setup-hits').querySelector('[data-node="'+n.index+'"]');
    if (focus) el?.focus({preventScroll:true});
    el?.scrollIntoView({block:'nearest'});
  }
  function zoom(n) {
    const bar=graph?.bars.get(n?.id);
    if (bar) setWindow(bar.x0,bar.x1);
  }
  function color(n,T) {
    return n.mask===1 ? T.left : n.mask===2 ? T.right : T.flameRoot;
  }
  function drawMini(ctx,w,h,T) {
    if (model()) P.mini(ctx,w,h,graph.chart,1,color,T);
  }
  function frames() {
    const box=$('setup-frames'), width=box.clientWidth;
    if (!graph || !width) return;
    const canvas=$('setup-canvas'), panel=$('setup'), hits=$('setup-hits');
    const rowHeight=matchMedia('(pointer:coarse)').matches ? 28 : P.rowHeight;
    const y0=P.axisHeight+8, height=y0+Math.max(1,graph.chart.levels.length)*rowHeight;
    box.style.height=height+'px';
    const stamp=[...win,width,rowHeight].join('|'), rebuild=drawn!==graph || drawWindow!==stamp;
    // Keep the backing canvas within the visible panel even for very deep recordings.
    const view=X.layerView(box,width,height);
    const y=Math.min(height-1,Math.max(0,Math.floor(panel.scrollTop-box.offsetTop)));
    const bottom=Math.min(height,y+panel.clientHeight+1,view.y+view.h);
    view.y=Math.max(y,view.y);view.h=Math.max(1,bottom-view.y);
    const viewport=[view.x,view.y,view.w,view.h,view.s].join('|');
    if (!rebuild && viewport===drawView && drawTheme===X.T) return;
    drawn=graph;drawWindow=stamp;drawView=viewport;drawTheme=X.T;
    const ctx=canvas.getContext('2d'), T=X.T, [d0,d1]=win;
    ctx.setTransform(...X.toView(X.fitCanvas(canvas,width,height,view)));
    ctx.clearRect(view.x,view.y,view.w,view.h);
    if (!graph.chart.rects.length) {
      hits.innerHTML=X.S.range ? '<p>No queries in this time range. <button class="text-btn small" id="setup-clear">Clear range</button></p>' :
        '<p>Select a left or right fill in Datasets to see its paths.</p>';
      return;
    }
    P.axisLine(ctx,0,width,P.axisHeight,T);
    P.durationTicks(ctx,graph.totalMs,d0,d1,0,width,P.axisHeight);
    const html=[];
    function hitbox(rc,sx,ex,y) {
      const n=rc.node,left=Math.max(0,sx),right=Math.min(width,Math.max(sx+1,ex));
      if (right<=left) return;
      const title=display(n.path)+' · '+presence[n.mask]+' · '+[...n.datasets].map(X.groupName).join(', ');
      html.push('<button type="button" class="setup-frame" data-node="'+n.index+'" data-fill="'+n.mask+
        '" aria-label="'+esc(title)+'" title="'+esc(title)+'" style="left:'+left+'px;width:'+(right-left)+
        'px;top:'+y+'px;height:'+rowHeight+'px">'+esc(n.name)+'</button>');
    }
    // The painted rectangles also define the pointer and keyboard hit targets.
    P.rows(ctx,graph.chart,{d0,d1,xL:0,xR:width,y0,top:rebuild?0:view.y,bottom:rebuild?height:bottom},
      {color,rowHeight,frame:rebuild?hitbox:null},T);
    if (!rebuild) return;
    const focused=hits.contains(document.activeElement);
    hits.innerHTML=html.join('');
    mark();
    if (focused) hits.querySelector('[tabindex="0"]')?.focus({preventScroll:true});
  }
  function mark() {
    const buttons=$('setup-frames').querySelectorAll('[data-node]');
    let tab=null;
    for (const el of buttons) {
      const n=graph.nodes[Number(el.dataset.node)];
      el.tabIndex=-1;if (n.id===focusPath) tab=el;
      el.setAttribute('aria-pressed',String(selection.includes(n)));
      el.toggleAttribute('data-target',!!drag?.moving && M.canMerge(selection,n));
    }
    if (!tab) tab=buttons[0];
    if (tab) tab.tabIndex=0;
  }
  function pick(n,add=false) {
    if (!n || busy) return;
    X.setupPicker.close();$('setup-custom').hidden=true;
    if (n.depth===0) {if (add) return;selection=[];}
    else if ((add || extend) && selection.length) {
      const chain=M.chain(selection[0],n);
      if (!chain.length) {note('Choose an ancestor or descendant of the selected slab.');return;}
      selection=chain;
    } else selection=[n];
    focusPath=n.id;extend=false;mark();controls();note('');
  }
  function fullReview() {
    return X.S.range ? X.alignment.review(draft,X.S.side) : review;
  }
  function translate(to) {
    const n=leaf();if (!n || busy) return;
    const full=fullReview();
    stage(M.move(draft,full,n,to),to,to?'':'Children moved to '+display(n.parent.path)+'.');
  }
  function merge(n) {
    if (M.canMerge(selection,n)) translate(n.path);
    else note('Choose a differently colored path in a sibling branch.');
  }
  function rename() {
    const input=$('setup-name'),name=input.value.trim();
    if (!name || !leaf()) {input.focus();return;}
    translate([...leaf().path.slice(0,-1),name]);
  }
  function controls() {
    const n=leaf(),readonly=busy || !n;
    $('setup-selected').textContent=n ? display(n.path)+' · '+[...n.datasets].map(X.groupName).join(', '):
      matchMedia('(pointer:coarse)').matches ? 'Tap a slab to edit it. Use Select chain to include a parent.' :
      'Select a slab to edit it. Drag to a different color to merge. Shift-click to select a chain.';
    $('setup-selected').parentElement.hidden=!graph.chart.rects.length;
    $('setup-extend').textContent=extend?'Pick other end':'Select chain';
    $('setup-actions').hidden=!n;
    const name=$('setup-name');
    if (name.dataset.path!==n?.id) {name.value=n?.name||'';name.dataset.path=n?.id || '';}
    $('setup-extend').setAttribute('aria-pressed',String(extend));
    $('setup-fit').disabled=$('setup-find').disabled=!graph.chart.rects.length;
    for (const el of $('setup-actions').querySelectorAll('input,button,select')) el.disabled=readonly;
    $('setup-undo').disabled=busy || !history.length;
    $('setup-apply').disabled=busy || !dirty;
  }
  function lists() {
    if (listed===graph) return;
    listed=graph;
    searches.clear();
    for (const n of graph.nodes) if (n.depth>0) searches.set(display(n.path),n);
    // An imported rule can already have moved the span the user is looking for.
    for (const entries of review.paths.values()) for (const r of entries.values()) {
      if (!r.sides || !r.to || r.from.length<2) continue;
      const label=display(r.from);
      if (!searches.has(label)) searches.set(label,graph.byPath.get(r.dest));
    }
    $('setup-paths').innerHTML=[...searches.keys()].sort().map(s=>'<option value="'+esc(s)+'"></option>').join('');
    X.setupRules.render(saved,draft,fullReview(),display);
  }
  function render() {
    const box=$('setup');box.style.top=X.contentTop()+'px';
    if (!model()) return;
    frames();lists();controls();mark();
    $('setup-rules').inert=$('setup-limits').inert=busy;
  }
  function find(exact) {
    const value=$('setup-find').value.trim(), q=value.toLowerCase();
    if (!q || !graph) return;
    const n=searches.get(value) || (!exact && [...searches].find(([name])=>name.toLowerCase().includes(q))?.[1]);
    if (n) {extend=false;pick(n);zoom(n);scrollToFrame(n);}
    else if (!exact) note('No matching path.');
  }
  const hit=el=>el?.closest?.('#setup-frames [data-node]');
  const frame=el=>el && graph?.nodes[Number(el.dataset.node)];
  function keydown(e) {
    if (e.key==='Escape' && drag) {cancelDrag();mark();note('Drag canceled.');e.preventDefault();return true;}
    if (drag?.moving) {e.preventDefault();return true;}
    if (e.key==='Escape' && e.target.closest('#setup-custom')) {
      e.preventDefault();$('setup-cancel-path').click();return true;
    }
    if (e.target.closest('input,select,textarea')) return false;
    const k=e.key.toLowerCase();
    if ((e.ctrlKey || e.metaKey) && k==='z' && !e.shiftKey) {e.preventDefault();undo();return true;}
    if (e.ctrlKey || e.metaKey || e.altKey || !e.target.closest('#setup')) return false;
    if (k==='backspace' || k==='delete') {
      if (!e.target.closest('#setup-frames,#setup-actions')) return false;
      const focused=frame(hit(e.target));
      if (focused && leaf() && !selection.includes(focused)) pick(focused);
      if (!e.repeat) translate(null);
    } else if (k==='f') setWindow(0,1);
    else if (k==='f2' && leaf()) {$('setup-name').focus();$('setup-name').select();}
    else if (k==='escape') {extend=false;selection=[];$('setup-custom').hidden=true;controls();mark();note('');}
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
  function preview(e,target) {
    const tip=$('setup-preview'), n=leaf(), valid=M.canMerge(selection,target);
    const reason=target?.mask===n.mask ? 'Choose a different color' : 'Choose a sibling branch';
    tip.textContent=display(n.path)+' · '+[...n.datasets].map(X.groupName).join(', ')+
      (valid ? ' → '+display(target.path) : ' · '+reason);
    tip.hidden=false;
    tip.style.left=clamp(e.clientX+12,6,innerWidth-tip.offsetWidth-6)+'px';
    tip.style.top=(e.clientY+tip.offsetHeight+22<innerHeight ? e.clientY+16 : e.clientY-tip.offsetHeight-12)+'px';
  }
  function init() {
    const box=$('setup-frames');
    $('setup').addEventListener('scroll',()=>X.schedule(frames),{passive:true});
    window.addEventListener('blur',cancelDrag);
    window.addEventListener('resize',cancelDrag);
    box.onfocusin=e=>{
      const n=frame(hit(e.target));if (n) {focusPath=n.id;mark();}
    };
    box.onkeydown=e=>{
      const n=frame(hit(e.target));if (!n) return;
      const siblings=graph.chart.levels[n.depth].filter(b=>b.node.parent===n.parent).map(b=>b.k), i=siblings.indexOf(n.index);
      let next;
      switch (e.key) {
        case 'ArrowUp': next=n.parent.depth>=0?n.parent.index:undefined;break;
        case 'ArrowDown': next=graph.chart.levels[n.depth+1]?.find(b=>b.node.parent===n)?.k;break;
        case 'ArrowLeft': next=siblings[i-1];break;
        case 'ArrowRight': next=siblings[i+1];break;
        case 'Home': next=siblings[0];break;
        case 'End': next=siblings.at(-1);break;
        default:return;
      }
      e.preventDefault();
      if (next===undefined) return;
      const target=graph.nodes[next];
      extend=false;pick(target,e.shiftKey);
      if (focusPath!==target.id) return;
      reveal(target);frames();X.nav.draw();scrollToFrame(target,true);
    };
    box.onclick=e=>{
      if (e.target.id==='setup-clear') {X.setRange(null);return;}
      if (suppressClick && e.detail) {suppressClick=false;return;}
      const el=hit(e.target), n=frame(el);
      pick(n,e.shiftKey);
      if (n && selection.includes(n) && el.offsetWidth<24) {
        reveal(n);frames();X.nav.draw();scrollToFrame(n,true);
      }
    };
    box.ondblclick=e=>zoom(frame(hit(e.target)));
    box.onpointerdown=e=>{
      suppressClick=false;
      const n=frame(hit(e.target));
      if (!busy && !drag && e.isPrimary && e.button===0 && n?.depth>0) drag={n,x:e.clientX,y:e.clientY,id:e.pointerId};
    };
    box.onpointermove=e=>{
      if (!drag || drag.id!==e.pointerId) return;
      if (!drag.moving) {
        if (Math.hypot(e.clientX-drag.x,e.clientY-drag.y)<5) return;
        // A pending chain applies to a click. A drag starts on the actual slab.
        extend=false;
        if (!selection.includes(drag.n)) pick(drag.n);
        else controls();
        drag.moving=true;box.setPointerCapture(e.pointerId);mark();
      }
      const el=hit(document.elementFromPoint(e.clientX,e.clientY));
      preview(e,frame(el));
      if (drag.over!==el) {
        drag.over?.removeAttribute('data-over');drag.over=el;
        if (el && M.canMerge(selection,frame(el))) el.setAttribute('data-over','');
      }
    };
    function end(e,drop) {
      if (!drag || drag.id!==e.pointerId) return;
      const moving=drag.moving;
      cancelDrag();
      if (moving && drop) {
        const n=frame(hit(document.elementFromPoint(e.clientX,e.clientY)));
        if (n) merge(n);
      }
    }
    box.onpointerup=e=>end(e,true);box.onpointercancel=box.onlostpointercapture=e=>end(e,false);
    box.onpointerleave=()=>{if (!drag?.moving) drag=null;};
    box.addEventListener('wheel',e=>{
      const r=box.getBoundingClientRect();
      const dx=e.deltaX || (e.shiftKey?e.deltaY:0), [a,b]=win;
      if (dx) setWindow(...X.flameWindow.pan(a,b,dx/r.width));
      else setWindow(...X.flameWindow.zoom(a,b,clamp((e.clientX-r.left)/r.width,0,1),Math.exp(clamp(e.deltaY,-150,150)*.006),1));
      e.preventDefault();
    },{passive:false});
    $('setup-find').oninput=()=>find(true);
    $('setup-find').onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();find(false);}};
    $('setup-fit').onclick=()=>setWindow(0,1);
    $('setup-name').onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();rename();}};
    $('setup-rename').onclick=rename;
    $('setup-extend').onclick=()=>{extend=!extend;controls();note('');};
    $('setup-destination').onclick=()=>{
      if (!leaf() || busy) return;
      $('setup-custom').hidden=true;
      X.setupPicker.prepare(graph,selection,display,presence,merge);
    };
    $('setup-enter-path').onclick=()=>{
      X.setupPicker.close();
      $('setup-custom').hidden=false;$('setup-path').value=display(leaf().path);$('setup-path').focus();
    };
    $('setup-custom').onsubmit=e=>{
      e.preventDefault();
      const names=[],input=$('setup-path');let name='',escaped=false;
      for (const ch of input.value) {
        if (escaped) {name+=ch;escaped=false;}
        else if (ch==='\\') escaped=true;
        else if (ch==='/') {names.push(name.trim());name='';}
        else name+=ch;
      }
      names.push(name.trim());
      if (escaped || names.length<2 || names[0]!==X.UNIT || names.some(n=>!n)) {
        note('Start with '+X.UNIT+' / and enter a name after each slash.');input.focus();return;
      }
      translate(names);$('setup-custom').hidden=true;
    };
    $('setup-cancel-path').onclick=()=>{$('setup-custom').hidden=true;$('setup-destination').focus();};
    $('setup-skip').onclick=()=>translate(null);
    $('setup-undo').onclick=undo;$('setup-apply').onclick=apply;
    $('setup-rules').onclick=e=>{
      const el=e.target.closest('[data-rule]');if(!el || busy)return;
      const id=el.dataset.id,s=M.configFor(draft,id),i=Number(el.dataset.rule);
      stage(M.put(draft,id,{...s,rules:s.rules.filter((_,j)=>j!==i)}),s.rules[i].from,'Rule removed.');
    };
    $('setup-limits').onchange=e=>{
      const el=e.target;if (!el.matches('input') || busy) return;
      stage(M.strict(draft,el.dataset.id,el.checked,X.S.side),null,'Path filter changed.');
    };
  }
  X.setup={init,render,status,model,setWindow,window:()=>win,drawMini,key:keydown};
})();
