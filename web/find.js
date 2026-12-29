// One search field with three kinds of names. Tables filter, charts keep
// their geometry and selection, Setup can also match a full recorded path.
(function () {
  'use strict';
  const X=window.TX, {$,S}=X;
  const controls=$('controls'), bar=$('find'), box=$('find-box'), input=$('find-input'), toggle=$('find-open');
  const count=$('find-count'), prev=$('find-prev'), next=$('find-next');
  const task=X.tasks.latest(()=>{});
  let field,view,source,term='',hits,index=-1,pending=0,current;
  const query=()=>S[field].trim().toLowerCase();
  const table=()=>S.view==='spans' || S.view==='phase-overview';

  // Measure only on opening or resizing. Keep the trigger and the covered
  // controls in their flex line, with no tab stops behind the editor.
  const slots=[...controls.querySelectorAll('.row > *, #comparison-presets, .chips > *')];
  const resize=new ResizeObserver(place);
  function place() {
    if (box.hidden) return;
    const mid=bar.offsetTop+bar.offsetHeight/2, width=controls.clientWidth;
    const row=slots.filter(el=>el.offsetTop<=mid && el.offsetTop+el.offsetHeight>mid);
    const first=row.find(el=>el.id!=='views' && el.offsetLeft<bar.offsetLeft);
    const start=first?.offsetLeft ?? bar.offsetLeft;
    const left=width-start>=300 ? start : 0;
    const right=Math.min(width,Math.max(bar.offsetLeft+bar.offsetWidth,left+360));
    const covered=row.filter(el=>el.offsetLeft<right && el.offsetLeft+el.offsetWidth>left);
    for (const el of slots) el.toggleAttribute('data-find-covered',covered.includes(el));
    box.style.left=left+'px';
    box.style.width=right-left+'px';
  }
  function mark() {
    const q=input.value.trim();
    toggle.classList.toggle('active',!!q);
    toggle.title=q ? input.placeholder+' • “'+q+'” (Esc to clear)' : input.placeholder+' (/)';
    toggle.setAttribute('aria-label',toggle.title);
  }
  function open() {
    box.hidden=false;
    toggle.setAttribute('aria-expanded','true');
    place();
    resize.observe(controls);
    resize.observe(bar);
    input.focus({preventScroll:true});input.select();
    refresh();
  }
  function collapse() {
    if (box.hidden) return;
    resize.disconnect();
    box.hidden=true;
    toggle.setAttribute('aria-expanded','false');
    for (const el of slots) el.removeAttribute('data-find-covered');
    mark();
  }
  function close() {
    if (box.hidden && !query()) return false;
    const focused=bar.contains(document.activeElement);
    if (input.value) {input.value='';filter();}
    if (box.hidden) mark(); else collapse();
    if (focused) toggle.focus({preventScroll:true});
    return true;
  }
  function result(owner,total,i=-1) {
    if (owner!==S.view || !query()) return;
    if (owner==='setup') index=i;
    const position=i>=0 ? X.fmtInt(i+1)+'/' : '';
    const size=total===undefined ? '…' : X.fmtInt(total);
    if (count.textContent!==position+size) {
      count.textContent=position;
      if (position) count.append(document.createElement('wbr'));
      count.append(size);
    }
    bar.setAttribute('aria-busy',String(total===undefined));
    count.hidden=false;
    prev.hidden=next.hidden=table();
    prev.disabled=next.disabled=total===0;
  }
  function reset() {
    task.cancel();source=hits=current=null;term='';index=-1;pending=0;
    bar.setAttribute('aria-busy','false');
    count.hidden=prev.hidden=next.hidden=true;
  }
  function sync() {
    const key=S.tab==='setup'?'pathQuery':S.tab==='violins'?'phaseQuery':'spansQuery';
    const changed=view!==S.view || key!==field;
    if (!changed && input.value===S[field]) return;
    reset();
    if (changed) collapse();
    field=key;view=S.view;
    input.value=S[field];
    if (view==='timeline' || view==='flame' || view==='violins') term=query();
    input.placeholder=field==='pathQuery'?'Find a path':field==='phaseQuery'?'Find a phase':'Find a span';
    input.setAttribute('aria-label',input.placeholder);
    input.setAttribute('aria-controls',view);
    mark();
  }
  function filter() {
    S[field]=input.value;
    reset();
    if (query()) result(view);
    if (S.view==='setup') X.setupPaths.filter();
    else if (table()) {
      $(S.view).scrollTop=0;
      X.render();
    } else {
      term=query();
      refresh();
      paint();
    }
  }
  function paint() {
    if (S.view==='violins') X.violins.drawHover();
    if (S.view==='flame') X.flame.render();
    if (S.view==='timeline') X.timeline.render();
  }

  // Store one cumulative count per matching block, even when every
  // occurrence matches. A jump reads at most one block again. Timeline
  // uses recorded names, the merged profiles use their aligned geometry.
  function* scan(model,q) {
    const blocks=[], dictionaries=new Map();
    let length=0,work=0;
    const sources=model.cols ? [model] : model.sync ? [model.sync,...model.tracks] : model.units;
    for (const item of sources) {
      if (!(++work&1023)) yield;
      let n,test;
      if (model.cols) {
        n=item.cols.length;
        test=i=>item.cols[i].label.toLowerCase().includes(q);
      } else if (model.sync) {
        n=item.rects.length;
        test=i=>item.rects[i].node.name?.toLowerCase().includes(q);
      } else {
        const k=X.data.units[item].k, chunk=X.recordedChunk(k);
        let matches=dictionaries.get(k);
        if (matches===undefined) {
          matches=new Uint8Array(chunk.names.length);
          let found=false;
          for (let j=0;j<matches.length;j++) {
            if (j && !(j&4095)) yield;
            if (chunk.names[j].toLowerCase().includes(q)) {matches[j]=1;found=true;}
          }
          if (!found) matches=null;
          dictionaries.set(k,matches);
        }
        if (!matches) continue;
        const rows=chunk.trees[item-X.chunkStart(k)].rows;
        n=rows.length/5;
        test=i=>matches[rows[i*5]];
      }
      for (let start=0;start<n;start+=4096) {
        const end=Math.min(n,start+4096), before=length;
        for (let i=start;i<end;i++) if (test(i)) length++;
        if (length>before) blocks.push({item,start,before,test});
        if (end<n) yield;
      }
    }
    function at(k) {
      let lo=0,hi=blocks.length;
      while (lo+1<hi) {
        const m=(lo+hi)>>>1;
        if (blocks[m].before<=k) lo=m; else hi=m;
      }
      const {item,start,before,test}=blocks[lo];
      let left=k-before;
      for (let i=start;;i++) if (test(i) && !left--) return {item,i};
    }
    return {length,at};
  }
  function advance(delta) {
    if (S.view==='setup') {X.setupPaths.nextHit(delta);return;}
    if (!hits) {pending=delta;return;}
    const n=hits.length;
    if (!n) return;
    index=index<0 ? (delta>0?0:n-1) : (index+delta+n)%n;
    const {item,i}=current=hits.at(index);
    result(view,n,index);
    if (S.view==='violins') {
      current.width=X.violins.G.W;
      X.violins.reveal(i);
    }
    else if (S.tab==='profile') X.flame.revealFrame(item,item.rects[i]);
    else {
      if (S.view==='timeline') X.timeline.reveal(item,i);
      X.nav.showSpan(item,i,true);
    }
  }
  function refresh() {
    if (table() || S.view==='setup' || !query()) return;
    const ready=X.layout.ready && !X.viewLoader.busy;
    const model=ready && (S.view==='violins'?X.violins.G?.p:S.tab==='profile'?X.flame.profileModel():X.nav.model());
    const q=query();
    // Keep a finished search for reopening. If the view changes underneath
    // it, keep highlighting by name but defer the next scan until requested.
    if (box.hidden && !pending) {
      if (source && source!==model) {reset();term=q;}
      return;
    }
    if (!model) {
      source=hits=current=null;task.cancel();result(view);return;
    }
    if (source===model && term===q) {
      // A resize can land between typing and the next chart frame.
      if (S.view==='violins' && current && current.width!==X.violins.G.W) {
        current.width=X.violins.G.W;
        X.violins.reveal(current.i);
      }
      return;
    }
    source=model;term=q;hits=current=null;index=-1;
    result(view);
    const delay=!model.cols && X.layout.pathCount>10000 ? 90 : 0;
    task.run(scan(model,q),list=>{
      hits=list;
      result(view,list.length);
      if (pending || (S.view==='violins' && !box.hidden)) advance(pending || 1);
      pending=0;
    },delay).catch(error=>X.toast('Could not search. '+error.message));
  }
  function init() {
    toggle.onclick=open;
    $('find-close').onclick=close;
    prev.onclick=()=>advance(-1);
    next.onclick=()=>advance(1);
    // WebKit can blur an input without focusing the button being clicked.
    box.onmousedown=e=>{if (e.target!==input) e.preventDefault();};
    box.addEventListener('focusout',e=>{if (!box.contains(e.relatedTarget)) collapse();});
    input.oninput=filter;
    input.onkeydown=e=>{
      if (e.isComposing) return;
      if (e.key==='Escape') close();
      else if (e.key==='Enter') {
        if (query() && !table() && (e.shiftKey || (index<0 && !pending))) advance(e.shiftKey?-1:1);
        collapse();
        toggle.focus({preventScroll:true});
      } else if ((e.key==='ArrowDown' || e.key==='ArrowUp') && query() && !table())
        advance(e.key==='ArrowDown'?1:-1);
      else return;
      e.preventDefault();e.stopPropagation();
    };
  }
  X.find={init,sync,refresh,open,collapse,close,result,
    get current(){return current;},get term(){return term;}};
})();
