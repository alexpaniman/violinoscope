// One table per search result. It owns the mounted controls and their
// timing previews. Selection belongs to the picker across scrolls and searches.
(function () {
  'use strict';
  const X=window.TX, {esc}=X, height=28;
  X.pickerTable=function (list,rows,{author,parent,sideName,ticked,query,reveal,highlighted}) {
    const body=list.querySelector('.add-rows'), header=list.querySelector('.add-columns');
    const timings=X.tasks.latest(busy=>body.setAttribute('aria-busy',String(busy)));
    const mounted=new Map();
    let frame, lastScroll=-Infinity;
    function paint() {
      const rail=X.rows.rail(rows.length,height,(list.clientHeight||320)-header.offsetHeight);
      // Reveal a deeply nested match once, keeping its callers in view.
      const show=!frame && reveal && rows.first!==undefined;
      const scroll=show ? rail.reveal(rows.first,0) : list.scrollTop;
      const next=rail.frame(scroll), {first,end,top}=next;
      if (frame && first===frame.first && end===frame.end && top===frame.top) return;
      const items=rows.slice(first,end);
      // One name can match thousands of paths. Keep completed timings
      // for overlapping rows and defer new trials during fast scrolling.
      const now=performance.now(), moving=frame && now-lastScroll<64;
      if (frame) lastScroll=now;
      if (author) for (const r of items) r.timing=mounted.get(r.route)?.timing;
      // Tabbing past the viewport scrolls the list. Keep the newly focused
      // control if its row is still mounted after the scroll.
      const active=document.activeElement;
      const focus=frame && body.contains(active) && active.closest('.add-row');
      const index=focus && frame.first+[...body.querySelectorAll('.add-row')].indexOf(focus);
      // Replacing the rows can briefly collapse the scroll area in WebKit.
      // Keep its full height until this search ends.
      if (!frame && rows.length) body.style.height=rail.size+'px';
      frame=next;
      mounted.clear();
      if (author) for (const r of items) mounted.set(r.route,r);
      body.innerHTML=markup(items,top);
      if (focus && index>=first && index<end) {
        const target=active.matches('[data-branch]') ? '[data-branch]' : '[data-id]';
        body.querySelectorAll('.add-row')[index-first].querySelector(target)?.focus({preventScroll:true});
      }
      if (show) list.scrollTop=scroll;
      if (!author || !sideName) return;
      const elements=body.querySelectorAll('.tree-row');
      let missing=false;
      for (let j=0;j<items.length;j++) {
        const r=items[j];
        if (r.timing) writeTime(elements[j],r.timing);
        else if (r.match) missing=true;
      }
      if (!missing) {timings.cancel();return;}
      timings.run(fillTimes(items,elements),null,moving ? 48 : 0).catch(error=>{
        if (frame!==next) return;
        for (const cell of body.querySelectorAll('.picker-pair .pct'))
          if (cell.textContent==='…') cell.textContent='—';
        X.toast('Could not calculate timing previews. '+error.message);
      });
    }
    function cancel() {
      frame=null;
      body.style.height='';
      timings.cancel();
    }
    // Fill cells in place without resetting focus or checked paths.
    function writeTime(row,{recorded,violin,owner,error}) {
      const pair=row.querySelector('.picker-pair');
      pair.firstElementChild.textContent=recorded;
      pair.lastElementChild.textContent=violin;
      if (owner) pair.lastElementChild.title=owner;
      if (error) row.querySelector('.nm').title=error;
    }
    function* fillTimes(items,elements) {
      const {mode,stat}=X.S, side=sideName==='right' ? 1 : 0;
      const value=v=>Number.isFinite(v) ? X.phaseStats.format(v,mode) : '—';
      for (let j=0;j<items.length;j++) {
        const r=items[j];
        if (!r.match || r.timing) continue;
        const preview=r.pick ? yield* author.previewSteps(parent,r.name) : null;
        const current=!r.pick && r.addedId;
        const violin=current ? author.current(X.layout.parentOf(current) ?? X.ROOT2,current,mode,stat) : preview?.display?.(mode,stat);
        const recorded=author.recorded(parent,r,mode,stat);
        const retained=preview?.retained.filter(m=>m.ms[side]>0).map(m=>m.label);
        r.timing={recorded:value(recorded[side]),violin:value(violin?.[side]),
          owner:retained?.length ? 'Time stays in '+retained.join(', ') : '',
          error:!r.conflict && preview?.error};
        writeTime(elements[j],r.timing);
        yield;
      }
    }
    const check=(id,key)=>id?'<input type="checkbox" data-id="'+esc(id)+'"'+(ticked.has(key)?' checked':'')+'>':'<span></span>';
    function treeRow(r) {
      // Only a matching row can be picked. Keep its callers for context.
      const show=r.match && !!sideName;
      const current=r.match && !r.pick && r.addedId;
      const fold=r.hasChildren ? '<button type="button" class="quiet-btn" data-branch="'+r.route+'" aria-expanded="'+r.open+
        '" aria-label="'+esc((r.open?'Collapse ':'Expand ')+r.label)+'">'+X.icon(r.open?'chevron-down':'chevron-right',12)+'</button>':'<span></span>';
      const pick=r.match && r.pick && window.ViolinTree.pick(r.name);
      const added=r.addedId ? '<small class="picker-added" title="'+esc('Already added under '+
        X.layout.label(X.layout.modelParent(r.addedId) || parent))+'">'+(current ? 'Added' : 'In layout')+'</small>' : '';
      const box=current ? '<input type="checkbox" checked disabled aria-label="'+
        esc(r.label+' already added')+'">' : check(pick,r.route);
      const pair=show ? '<div class="picker-pair"><span class="pct">…</span><span class="pct">…</span></div>' : '';
      return '<div class="add-row tree-row'+(r.match?'':' caller')+(highlighted(r.route)?' path-match':'')+'" data-route="'+r.route+'" style="--depth:'+r.depth+'">'+
        '<div class="picker-name">'+fold+'<label>'+box+'<span class="nm" title="'+esc((r.match && r.conflict) || r.label)+'">'+esc(r.label)+
        '</span>'+added+'</label></div>'+pair+'</div>';
    }
    function markup(items,top) {
      const lines=items.map(r=>author ? treeRow(r) :
        '<label class="add-row">'+check(r.id,r.id)+'<span class="nm">'+esc(r.label)+'</span><span class="pct">'+(Number.isFinite(r.share)?X.fmtPct(r.share):'')+'</span></label>');
      return rows.length ? '<div style="height:'+top+'px"></div>'+lines.join('') :
        '<p class="add-none">'+(query?'No matches':!author?'Nothing hidden here':'No further spans in this scope')+'</p>';
    }
    return {paint,mounted,cancel,get busy(){return timings.busy;}};
  };
})();
