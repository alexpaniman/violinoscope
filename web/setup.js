// Edit the shared path tree. A draft can contain several gestures before the report is reindexed.
(function () {
  'use strict';
  const X=window.TX, {$,esc,clamp}=X, M=X.setupModel;
  const key=JSON.stringify, presence=['','Left','Right','Both'];
  const display=path=>path.map(s=>s.replaceAll('\\','\\\\').replaceAll('/','\\/')).join(' / ');
  let saved=null,draft=null,roles='',review,graph,selection=[],win=[0,1];
  let dirty=false,busy=false,extend=false,drag=null,suppressClick=false,focusPath=null;
  let drawn=null,drawWindow='',listed=null;
  const searches=new Map();
  const history=[];
  function status() {
    if (!X.layout.ready) return;
    const active=X.alignment.spec, fills=key(X.S.side);
    if (!busy && active!==saved) {saved=draft=active;history.length=0;dirty=false;invalidate();}
    if (fills!==roles) {
      roles=fills;win=[0,1];selection=[];drag=null;extend=false;
      $('setup-find').value='';$('setup-custom').hidden=true;invalidate();
    }
    if (!review) review=X.alignment.review(draft||{},X.S.side);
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
    history.push({config:draft,path:leaf()?.path});
    restore(next,path);note(message);
  }
  function restore(next,path) {
    draft=next;dirty=key(next)!==key(saved);invalidate();model();
    const n=path && graph.byPath.get(key(path));
    $('setup-custom').hidden=true;selection=n && n.depth>0 ? [n] : [];extend=false;
    render();X.nav.draw();
  }
  function undo() {
    if (busy || !history.length) return;
    const edit=history.pop();restore(edit.config,edit.path);
    note(dirty?'Edit undone. Apply rules to update all views.':'Edit undone.');
  }
  async function apply() {
    if (busy || !dirty) return;
    busy=true;controls();note('Updating all report views…');
    try {
      await X.alignment.apply(draft);
      saved=draft;dirty=false;note('Rules applied to all report views.');
    } catch (e) {note(e.message);}
    finally {busy=false;render();}
  }
  function setWindow(a,b) {
    const span=clamp(b-a,1e-12,1), left=clamp(a,0,1-span);
    win=[left,left+span];frames();X.nav.draw();
  }
  function zoom(n) {
    const bar=graph?.bars.get(n?.id);
    if (bar) setWindow(bar.x0,bar.x1);
  }
  function drawMini(ctx,w,h,T) {
    if (!model()) return;
    const step=(h-4)/Math.max(1,graph.chart.levels.length);
    for (const {x0,x1,depth,node} of graph.chart.rects) {
      ctx.fillStyle=[null,T.left,T.right,T.muted][node.mask];
      ctx.fillRect(x0*w,2+depth*step,(x1-x0)*w,Math.max(1,step-.5));
    }
  }
  function frames() {
    const box=$('setup-frames'), width=box.clientWidth;
    if (!graph || !width) return;
    const stamp=[...win,width].join('|');
    if (drawn===graph && drawWindow===stamp) return;
    drawn=graph;drawWindow=stamp;
    const focused=box.contains(document.activeElement);
    const [a,b]=win, html=[];
    for (const {x0,x1,depth,node:n} of graph.chart.rects) {
      const start=Math.max(x0,a),end=Math.min(x1,b),size=(end-start)/(b-a);
      if (size*width<.6) continue;
      const title=display(n.path)+' · '+presence[n.mask]+' · '+[...n.datasets].map(X.groupName).join(', ');
      html.push('<button type="button" class="setup-frame" data-node="'+n.index+'" data-fill="'+n.mask+
        '" aria-label="'+esc(title)+'" title="'+esc(title)+'" style="left:'+100*(start-a)/(b-a)+'%;width:'+100*size+
        '%;top:calc('+depth+' * var(--frame-h))">'+(size*width>=18 ? '<span>'+esc(n.name)+'</span>' : '')+'</button>');
    }
    box.style.setProperty('--levels',Math.max(1,graph.chart.levels.length));
    box.innerHTML=html.join('') || '<p>Select a left or right fill in Datasets to see its paths.</p>';
    mark();
    if (focused) box.querySelector('[tabindex="0"]')?.focus({preventScroll:true});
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
    $('setup-custom').hidden=true;
    if (n.depth===0) {if (add) return;selection=[];}
    else if ((add || extend) && selection.length) {
      const chain=M.chain(selection[0],n);
      if (!chain.length) {note('Choose an ancestor or descendant of the selected slab.');return;}
      selection=chain;
    } else selection=[n];
    focusPath=n.id;extend=false;mark();controls();note('');
  }
  function translate(to) {
    const n=leaf();if (!n || busy) return;
    stage(M.move(draft,review,n,to),to,to?'Translation ready. Apply rules to update all views.':'Path skipped. Its children move up one level.');
  }
  function merge(n) {
    if (M.canMerge(selection,n)) translate(n.path);
    else note('Choose a sibling of the top selected slab with a different color.');
  }
  function rename() {
    const input=$('setup-name'),name=input.value.trim();
    if (!name || !leaf()) {input.focus();return;}
    translate([...leaf().path.slice(0,-1),name]);
  }
  function controls() {
    const n=leaf(),readonly=busy || !n;
    $('setup-selected').textContent=n ? display(n.path)+' · '+[...n.datasets].map(X.groupName).join(', '):
      'Drag a slab onto a sibling of another color. Shift-click to select a chain.';
    $('setup-actions').hidden=!n;
    const name=$('setup-name');
    if (name.dataset.path!==n?.id) {name.value=n?.name||'';name.dataset.path=n?.id || '';}
    $('setup-extend').setAttribute('aria-pressed',String(extend));
    const dest=$('setup-destination');
    const choices=n?[...selection[0].parent.kids.values()].map(i=>graph.nodes[i]).filter(c=>M.canMerge(selection,c)):[];
    dest.innerHTML='<option value="">Merge into…</option>'+choices.map(c=>
      '<option value="'+c.index+'">'+esc(c.name)+' · '+presence[c.mask]+'</option>').join('')+'<option value="path">Enter full path…</option>';
    for (const el of $('setup-actions').querySelectorAll('input,button,select')) el.disabled=readonly;
    dest.disabled=readonly;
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
    const rows=[], other=[];
    const members=new Set(review.members.flatMap(side=>[...side]));
    for (const [id,s] of Object.entries(draft)) for (const [i,r] of (s.rules||[]).entries()) {
      (members.has(id)?rows:other).push('<div class="setup-rule"><span>'+esc(X.groupName(id))+'</span><span>'+esc(display(r.from))+
        '</span><span class="rule-to">'+X.icon('chevron-right',13)+esc(r.to?display(r.to):'Skip and promote children')+
        '</span><button class="quiet-btn" data-id="'+esc(id)+'" data-rule="'+i+'" aria-label="'+
        esc('Remove rule for '+display(r.from)+' in '+X.groupName(id))+'">'+X.icon('trash-2',14)+'</button></div>');
    }
    $('setup-rules').innerHTML=(rows.join('') || '<p>No rules for these fills.</p>')+
      (other.length?'<details><summary>Other datasets ('+other.length+')</summary>'+other.join('')+'</details>':'');
    $('setup-limits').querySelector('div').innerHTML=X.alignment.datasets.map(id=>'<label><input type="checkbox" data-id="'+
      esc(id)+'"'+(M.configFor(draft,id).only?' checked':'')+'>'+esc(X.groupName(id))+'</label>').join('');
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
    if (n) {pick(n);zoom(n);}
    else if (!exact) note('No matching path.');
  }
  const hit=el=>el?.closest?.('#setup-frames [data-node]');
  const frame=el=>el && graph?.nodes[Number(el.dataset.node)];
  function keydown(e) {
    if (e.target.closest('input,select,textarea')) return false;
    const k=e.key.toLowerCase();
    if ((e.ctrlKey || e.metaKey) && k==='z' && !e.shiftKey) {e.preventDefault();undo();return true;}
    if (e.ctrlKey || e.metaKey || e.altKey || !e.target.closest('#setup')) return false;
    if (k==='backspace' || k==='delete') {
      if (!e.target.closest('#setup-frames,#setup-actions')) return false;
      if (!e.repeat) translate(null);
    } else if (k==='f') setWindow(0,1);
    else if (k==='f2' && leaf()) {$('setup-name').focus();$('setup-name').select();}
    else if (k==='escape') {drag=null;extend=false;selection=[];controls();mark();}
    else return false;
    e.preventDefault();return true;
  }
  function init() {
    const box=$('setup-frames');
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
      const selector='[data-node="'+next+'"]';
      if (!box.querySelector(selector)) zoom(graph.nodes[next]);
      box.querySelector(selector)?.focus();
    };
    box.onclick=e=>{
      if (suppressClick && e.detail) {suppressClick=false;return;}
      pick(frame(hit(e.target)),e.shiftKey);
    };
    box.ondblclick=e=>zoom(frame(hit(e.target)));
    box.onpointerdown=e=>{
      suppressClick=false;
      const n=frame(hit(e.target));
      if (!busy && e.button===0 && n?.depth>0) drag={n,x:e.clientX,y:e.clientY,id:e.pointerId};
    };
    box.onpointermove=e=>{
      if (!drag || drag.id!==e.pointerId) return;
      if (!drag.moving) {
        if (Math.hypot(e.clientX-drag.x,e.clientY-drag.y)<5) return;
        if (!selection.includes(drag.n)) pick(drag.n);
        drag.moving=true;box.setPointerCapture(e.pointerId);mark();
      }
      const el=hit(document.elementFromPoint(e.clientX,e.clientY));
      if (drag.over!==el) {
        drag.over?.removeAttribute('data-over');drag.over=el;
        if (el && M.canMerge(selection,frame(el))) el.setAttribute('data-over','');
      }
    };
    function end(e,drop) {
      if (!drag || drag.id!==e.pointerId) return;
      const moving=drag.moving;drag.over?.removeAttribute('data-over');drag=null;
      if (moving) {
        suppressClick=true;
        const n=frame(hit(document.elementFromPoint(e.clientX,e.clientY)));
        if (drop && n) merge(n);
        mark();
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
    $('setup-extend').onclick=()=>{extend=!extend;controls();};
    $('setup-destination').onchange=e=>{
      if (e.target.value==='path' && leaf()) {
        $('setup-custom').hidden=false;$('setup-path').value=display(leaf().path);$('setup-path').focus();
        e.target.value='';return;
      }
      if(e.target.value) merge(graph.nodes[Number(e.target.value)]);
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
      stage(M.put(draft,id,{...s,rules:s.rules.filter((_,j)=>j!==i)}),s.rules[i].from,'Rule removed. Apply rules to update all views.');
    };
    $('setup-limits').onchange=e=>{
      const el=e.target;if (!el.matches('input') || busy) return;
      stage(M.strict(draft,el.dataset.id,el.checked,X.S.side),null,'Path filter changed. Apply rules to update all views.');
    };
  }
  X.setup={init,render,status,model,setWindow,window:()=>win,drawMini,key:keydown};
})();
