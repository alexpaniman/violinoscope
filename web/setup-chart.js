// The path editor uses the same stacked frames and duration axis as the
// profile. Only the visible rows have a backing canvas and focus targets.
(function () {
  'use strict';
  const X=window.TX, {$,clamp,esc}=X, P=X.flamePaint;
  const panel=$('setup-chart-scroll'), box=$('setup-frames'), hits=$('setup-hits'), canvas=$('setup-canvas');
  const axis=$('setup-axis'), axisHeight=P.axisHeight+6;
  let graph, win, rowHeight, last, visible, selection=[], focusPath, dragging=false;

  function color(n,T) { return n.mask===1 ? T.left : n.mask===2 ? T.right : T.flameRoot; }
  function drawMini(model,ctx,w,h,T) {
    if (model) P.mini(ctx,w,h,model.chart,1,color,T);
  }
  function control(n,left,width,y) {
    const title=X.setupModel.display(n.path)+' · '+X.setupModel.presence[n.mask]+' · '+n.datasets.map(X.groupName).join(', ');
    return '<button type="button" class="setup-frame" data-node="'+n.index+'" data-fill="'+n.mask+
      '" aria-label="'+esc(title)+'" title="'+esc(title)+'" style="left:'+left+'px;width:'+Math.max(1,width)+
      'px;top:'+y+'px;height:'+rowHeight+'px">'+esc(n.name)+'</button>';
  }
  function ensureFocus() {
    // The painter can collapse several siblings onto one pixel. Expose a
    // keyboard target for the focused path even if its neighbor was drawn.
    const old=hits.querySelector('[data-small]');
    if (old && frame(old)!==focusPath) old.remove();
    const rc=focusPath?.bar;
    if (!rc || hits.querySelector('[data-node="'+focusPath.index+'"]')) return;
    const [a,b]=win, y=rc.depth*rowHeight;
    if (rc.x1<a || rc.x0>b || y+rowHeight<visible.top || y>=visible.end) return;
    const width=box.clientWidth, scale=width/(b-a);
    const left=Math.max(0,(rc.x0-a)*scale), right=Math.min(width,(rc.x1-a)*scale);
    hits.insertAdjacentHTML('beforeend',control(focusPath,left,right-left,y));
    hits.lastElementChild.dataset.small='';
  }
  function mark() {
    if (graph?.chart.rects.length && visible) ensureFocus();
    let tab=null;
    for (const el of hits.querySelectorAll('[data-node]')) {
      const n=graph.nodes[+el.dataset.node];
      if (n===focusPath) tab=el;
      el.tabIndex=-1;
      el.setAttribute('aria-pressed',String(selection.includes(n)));
      el.toggleAttribute('data-target',dragging && X.setupModel.canMerge(selection,n));
    }
    tab ||= hits.querySelector('[data-node]');
    if (tab) tab.tabIndex=0;
  }
  function paint() {
    if (!graph || X.S.view!=='setup') return;
    rowHeight=matchMedia('(pointer:coarse)').matches ? 28 : 20;
    const empty=!graph.chart.rects.length;
    axis.hidden=empty;
    const height=empty ? 56 : graph.chart.levels.length*rowHeight;
    box.style.height=height+'px';
    const width=box.clientWidth;
    if (!width) return;
    const [d0,d1]=win, view=X.layerView(box,width,height);
    const top=Math.max(0,Math.floor(panel.scrollTop)), end=Math.min(height,top+panel.clientHeight);
    const stamp=[d0,d1,width,height,rowHeight,view.x,view.y,view.w,view.h,view.s].join('|');
    if (last===graph && visible.stamp===stamp && visible.theme===X.T && top>=visible.top && end<=visible.end) return;
    last=graph;
    const extra=Math.max(60,panel.clientHeight/3);
    visible={stamp,theme:X.T,top:Math.max(0,Math.floor(top-extra)),end:Math.min(height,Math.ceil(end+extra))};
    const bottom=Math.min(visible.end,view.y+view.h);
    view.y=Math.max(visible.top,view.y);
    view.h=Math.max(1,bottom-view.y);
    const ctx=canvas.getContext('2d');
    ctx.setTransform(...X.toView(X.fitCanvas(canvas,width,height,view)));
    ctx.clearRect(view.x,view.y,view.w,view.h);
    if (empty) {
      hits.innerHTML=X.S.range ? '<p>No spans in this time range. <button class="text-btn small" id="setup-clear">Clear range</button></p>' :
        '<p>Choose a left or right dataset to see its paths.</p>';
      return;
    }
    // Keep the ruler in view as users descend the stack. Match the width
    // inside the scrollbar, including on systems with a reserved gutter.
    const ruler=axis.getContext('2d');
    X.fitCanvas(axis,width,axisHeight,{x:0,y:0,w:width,h:axisHeight,s:view.s});
    ruler.setTransform(view.s,0,0,view.s,0,0);
    ruler.clearRect(0,0,width,axisHeight);
    P.axisLine(ruler,0,width,P.axisHeight,X.T);
    P.durationTicks(ruler,graph.totalMs,d0,d1,0,width,P.axisHeight);
    const html=[];
    function frame(rc,sx,ex,y) {
      const n=rc.node, left=Math.max(0,sx), right=Math.min(width,ex);
      // Subpixel targets overlap. Hit-test those by geometry, then zoom the
      // chosen path. Search and keyboard navigation cover every path.
      if (right-left>=6) html.push(control(n,left,right-left,y));
    }
    P.rows(ctx,graph.chart,{d0,d1,xL:0,xR:width,y0:0,top:view.y,bottom},{color,rowHeight,frame},X.T);
    const focused=hits.contains(document.activeElement);
    hits.innerHTML=html.join('');
    mark();
    if (focused) hits.querySelector('[tabindex="0"]')?.focus({preventScroll:true});
  }
  function render(model,window) {
    graph=model;
    win=window;
    paint();
  }
  function release() {
    graph=last=visible=focusPath=null;
    selection=[];
    hits.replaceChildren();
  }
  function highlight(nodes,focus,moving) {
    selection=nodes;focusPath=focus;dragging=moving;
    if (graph) mark();
  }
  const button=el=>el?.closest?.('#setup-frames [data-node]');
  const frame=el=>el && graph?.nodes[+el.dataset.node];
  function resolve(e,target) {
    if (!graph || !box.contains(target)) return {};
    const el=button(target), direct=frame(el);
    if (direct && e.pointerType!=='touch') return {node:direct,el};
    const rect=box.getBoundingClientRect();
    const line=graph.chart.levels[Math.floor((e.clientY-rect.top)/rowHeight)];
    const x=win[0]+(win[1]-win[0])*(e.clientX-rect.left)/rect.width;
    const node=X.flameGeometry.frameAt(line,x)?.node;
    return {node,el:direct===node ? el : null};
  }
  const at=e=>resolve(e,e.target).node;
  // Pointer capture sends events to the box. Resolve both the preview and
  // the drop at the pointer, including tiny bars with no DOM control.
  const dropTarget=e=>resolve(e,document.elementFromPoint(e.clientX,e.clientY));
  function adjacent(n,key) {
    const {levels}=graph.chart;
    if (key==='ArrowUp') return n.parent.depth>=0 ? n.parent : null;
    if (key==='ArrowDown') return levels[n.depth+1]?.find(b=>b.node.parent===n)?.node;
    const row=levels[n.depth], i=row.indexOf(n.bar);
    const sibling=i=>row[i]?.node.parent===n.parent ? row[i].node : null;
    if (key==='ArrowLeft') return sibling(i-1);
    if (key==='ArrowRight') return sibling(i+1);
    if (key==='Home') return row.find(b=>b.node.parent===n.parent)?.node;
    if (key==='End') return row.findLast(b=>b.node.parent===n.parent)?.node;
  }
  function scrollTo(n,focus=false) {
    const top=n.depth*rowHeight;
    const y=clamp(panel.scrollTop,top+rowHeight-panel.clientHeight,top);
    if (y!==panel.scrollTop) {panel.scrollTop=y;paint();}
    if (focus) hits.querySelector('[data-node="'+n.index+'"]')?.focus({preventScroll:true});
  }
  panel.addEventListener('scroll',()=>X.schedule(paint),{passive:true});
  new ResizeObserver(()=>X.schedule(paint)).observe(panel);
  X.setupChart={render,highlight,scrollTo,at,dropTarget,frame,button,adjacent,drawMini,release};
})();
