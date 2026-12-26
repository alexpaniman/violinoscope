// The plot represents the full matching graph. Scrolling only changes the
// buttons in the viewport. "All shown" always covers the same paths at a
// given zoom, including those outside the current scroll position.
(function () {
  'use strict';
  const X=window.TX, {esc}=X, height=23;
  X.pickerPlotSteps=function* (list,bars,query,ticked) {
    const body=list.querySelector('.add-rows'), needle=query.trim().toLowerCase();
    const matches=needle && new Uint8Array(bars.length);
    let lo=0, hi=1;
    if (needle) {
      lo=1;hi=0;
      // Preorder lets us mark the callers of matches in one reverse pass.
      let caller=-1;
      for (let i=bars.length-1;i>=0;i--) {
        if (i && !(i&8191)) yield;
        const {label,x0,x1,depth}=bars[i];
        if (label.toLowerCase().includes(needle)) {
          lo=Math.min(lo,x0);hi=Math.max(hi,x1);
          matches[i]=2;
        } else if (depth===caller) matches[i]=1;
        if (matches[i]) caller=depth-1;
      }
    }
    const plot=document.createElement('div');
    plot.className='picker-plot';
    plot.setAttribute('role','group');
    plot.setAttribute('aria-label','Span paths. Use the arrow keys to browse.');
    const mounted=new Map();
    const hit=i=>!needle || matches[i]===2;
    let levels, width, scale, area, cursor;
    const left=i=>Math.max(0,(bars[i].x0-lo)*scale);
    const right=i=>Math.min(width,(bars[i].x1-lo)*scale);

    function control(i) {
      const {row:r,paint,share,detail,x0,x1,depth}=bars[i];
      const start=left(i), w=right(i)-start;
      mounted.set(r.route,r);
      const title=r.label+' · '+X.fmtPct(share)+' covered'+(detail?'\n'+detail:'')+
        (r.conflict?' · '+r.conflict:r.existingId?' · Already added':'');
      // Crop the coverage band together with its frame.
      return `<button type="button" tabindex="-1" class="picker-slab${w<24?' narrow':''}" data-slab="${i}" data-route="${r.route}" aria-label="${esc(title)}" title="${esc(title)}"
        aria-disabled="${!hit(i) || !r.pick}" aria-pressed="${ticked.has(r.route)}" style="left:${start}px;top:${depth*height}px;width:${w}px;background:${paint};background-size:${(x1-x0)*scale}px 100%;background-position:${(x0-lo)*scale-start}px 0"><span>${esc(r.label)}</span></button>`;
    }
    // Thousands of sub-label-width calls can fit on a single screen.
    // Paint these onto one viewport canvas, materializing a button only
    // when an individual call is addressed by mouse, touch or keyboard.
    const canvas=document.createElement('canvas'), thin=[];
    const colors=new Map();
    function refresh() {
      if (!thin.length) return;
      const style=getComputedStyle(plot);
      const color=key=>{
        if (!colors.has(key)) colors.set(key,style.getPropertyValue(key).trim());
        return colors.get(key);
      };
      const x=Math.max(0,area.x), y=Math.max(0,area.y);
      const w=Math.min(width,area.endX)-x, h=Math.min(levels.length*height,area.endY)-y;
      const ctx=X.chartContext(canvas), s=window.devicePixelRatio || 1;
      ctx.setTransform(...X.toView(X.fitCanvas(canvas,width,levels.length*height,{x,y,w,h,s})));
      ctx.clearRect(x,y,w,h);
      const snap=t=>Math.round((t-lo)*scale*s)/s;
      for (const {i,join} of thin) {
        const bar=bars[i], top=bar.depth*height;
        bar.bands((a,b,key)=>{
          const start=snap(a), end=snap(b);
          if (end<=start) return;
          ctx.fillStyle=color(key);
          ctx.fillRect(start,top,end-start,height-1);
        });
        if (join) {
          ctx.fillStyle=color('--surface');
          ctx.fillRect(left(i)-.5,top,1,height-1);
        }
        if (ticked.has(bar.route)) {
          ctx.fillStyle=color('--picker-side');
          ctx.fillRect(left(i),top,right(i)-left(i),3);
        }
      }
    }
    function firstAt(line,x) {
      let a=0,b=line.length;
      while (a<b) {
        const mid=(a+b)>>>1;
        if (right(line[mid])<=x) a=mid+1; else b=mid;
      }
      return a;
    }
    const temporary=new Set();
    function retire(keep) {
      for (const el of temporary) {
        if (el===keep || el.tabIndex===0 || el===document.activeElement) continue;
        temporary.delete(el);
        mounted.delete(+el.dataset.route);
        el.remove();
      }
    }
    function materialize(i) {
      if (mounted.has(bars[i].route)) return button(i);
      retire();
      plot.insertAdjacentHTML('beforeend',control(i));
      temporary.add(plot.lastElementChild);
      return plot.lastElementChild;
    }
    function at(e) {
      const rect=plot.getBoundingClientRect(), x=e.clientX-rect.left, y=e.clientY-rect.top;
      const line=levels[Math.floor(y/height)];
      if (!line || y%height>=height-1) return;
      const i=line[firstAt(line,x)];
      if (i!==undefined && left(i)<=x) return i;
    }
    // Touch browsers can move the synthesized click onto a nearby button.
    // Use the original tap coordinate even when that neighbor has focus.
    let tap;
    plot.onpointerdown=e=>{tap=e.pointerType==='touch' ? at(e) : undefined;};
    plot.onpointercancel=()=>{tap=undefined;};
    function hitTarget(e) {
      if (!plot.contains(e.target)) return;
      if (e.detail && tap!==undefined) {
        const i=tap;
        tap=undefined;
        return materialize(i);
      }
      if (e.target!==plot) return e.target.closest('[data-slab]');
      if (thin.length) {
        const i=at(e);
        if (i!==undefined) return materialize(i);
      }
    }
    plot.onpointermove=e=>{if (!e.buttons && e.pointerType!=='touch' && e.target===plot) hitTarget(e);};

    function paint() {
      if (!levels.length) return;
      const x=list.scrollLeft,y=list.scrollTop, endX=x+list.clientWidth,endY=y+list.clientHeight;
      if (area && x>=area.x && y>=area.y && endX<=area.endX && endY<=area.endY) return;
      area={x:x-90,y:y-height*3,endX:endX+90,endY:endY+height*3};
      const items=[];
      let first;
      mounted.clear();thin.length=0;temporary.clear();
      for (let d=Math.max(0,Math.floor(area.y/height));d<levels.length && d*height<=area.endY;d++) {
        const line=levels[d];
        if (!line) continue;
        const a=firstAt(line,area.x);
        let previous;
        for (let j=a;j<line.length && left(line[j])<=area.endX;j++) {
          const i=line[j], start=left(i), w=right(i)-start;
          if (d*height>=y && start+w>x && start<endX) first ??= i;
          const join=w>3 && previous===bars[i].x0;
          previous=w>3 ? bars[i].x1 : null;
          if (bars.length>1000 && w<16) {
            thin.push({i,join});
            if (i!==cursor) continue;
          }
          if (join) items.push('<i class="picker-join" style="left:'+start+'px;top:'+(d*height)+'px"></i>');
          items.push(control(i));
        }
      }
      const focus=plot.contains(document.activeElement);
      plot.innerHTML=items.join('');
      if (thin.length) {plot.prepend(canvas);refresh();}
      const tab=button(cursor) || (first!==undefined && materialize(first)) || plot.querySelector('[data-slab]');
      if (tab) {
        tab.tabIndex=0;
        if (focus) tab.focus({preventScroll:true});
      }
    }
    const button=i=>i===undefined ? null : plot.querySelector('[data-slab="'+i+'"]');
    plot.onfocusin=e=>{
      const tab=plot.querySelector('[tabindex="0"]');
      if (tab) tab.tabIndex=-1;
      e.target.tabIndex=0;
      cursor=+e.target.dataset.slab;
      retire(e.target);
    };
    plot.onkeydown=e=>{
      if (e.altKey || e.ctrlKey || e.metaKey || !['ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Home','End'].includes(e.key)) return;
      e.preventDefault();
      const i=+e.target.dataset.slab, {depth,x0,x1}=bars[i], line=levels[depth];
      let next;
      if (e.key==='Home') next=line[0];
      else if (e.key==='End') next=line.at(-1);
      else if (e.key==='ArrowLeft') next=line[firstAt(line,left(i))-1];
      else if (e.key==='ArrowRight') next=line[firstAt(line,left(i))+1];
      else {
        const other=levels[depth+(e.key==='ArrowUp' ? -1 : 1)];
        if (other) {
          const j=other[firstAt(other,left(i))];
          if (j!==undefined && bars[j].x1>x0 && bars[j].x0<x1) next=j;
        }
      }
      if (next===undefined) return;
      cursor=next;
      reveal(next);
      materialize(next).focus({preventScroll:true});
    };
    function reveal(i) {
      const y=bars[i].depth*height, h=list.clientHeight-list.querySelector('.add-columns').offsetHeight;
      if (y<list.scrollTop || y+height>list.scrollTop+h) list.scrollTop=y-(h-height)/2;
      if (right(i)<list.scrollLeft || left(i)>list.scrollLeft+list.clientWidth)
        list.scrollLeft=(left(i)+right(i)-list.clientWidth)/2;
      paint();
    }
    function resize(zoom,scroll,search) {
      const selectable=[];
      levels=[];area=null;thin.length=0;tap=undefined;
      width=Math.max(1,list.clientWidth-10)*zoom;
      scale=width/(hi-lo);
      let match,firstHit;
      for (let i=0;i<bars.length;i++) {
        if (needle && !matches[i]) continue;
        if (right(i)-left(i)<1) continue;
        const {depth,route,pick}=bars[i];
        (levels[depth] ||= []).push(i);
        if (!hit(i)) continue;
        firstHit ??= i;
        if (!pick) continue;
        selectable.push(route);
        match ??= i;
      }
      if (!levels.length) {
        mounted.clear();
        body.innerHTML='<p class="add-none">'+(needle && hi<=lo ? 'No timed matches. Use Tree to include zero-duration paths.' :
          'These paths have no visible duration. Use Tree to select them.')+'</p>';
        return selectable;
      }
      plot.style.width=width+'px';
      plot.style.height=levels.length*height+'px';
      if (plot.parentNode!==body) body.replaceChildren(plot);
      list.scrollLeft=scroll;
      cursor ??= match ?? firstHit;
      if (search && needle && cursor!==undefined) reveal(cursor);
      else paint();
      return selectable;
    }
    return {resize,paint,mounted,refresh,hitTarget};
  };
})();
