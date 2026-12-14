// Canvas rendering shared by merged flame graphs, comparisons and the path editor.
(function () {
  'use strict';
  const X=window.TX,{visitStrip}=X.flameGeometry;
  const ROWH=15, AXIS=26;
  let palette, trackFills;
  const labelInk = new Map();
  function shade(T,color) {
    if (palette!==T) { palette=T; trackFills=new Map(); }
    if (!trackFills.has(color)) trackFills.set(color,X.mix(color,T.bg,0.8));
    return trackFills.get(color);
  }
  function ink(fill) {
    if (!labelInk.has(fill)) labelInk.set(fill,X.inkOn(fill));
    return labelInk.get(fill);
  }
  // A label can cross two fills with very different luminance.
  function barText(ctx,text,x,y,base) {
    ctx.strokeStyle=base;
    ctx.lineWidth=2;
    ctx.lineJoin='round';
    ctx.strokeText(text,x,y);
    ctx.fillStyle=ink(base);
    ctx.fillText(text,x,y);
  }

  function axisLine(ctx,xL,xR,top,T) {
    ctx.strokeStyle=T.line;
    ctx.beginPath();ctx.moveTo(xL,top-.5);ctx.lineTo(xR,top-.5);ctx.stroke();
    ctx.font='400 11px '+X.SANS;ctx.fillStyle=T.muted;ctx.textBaseline='alphabetic';
  }
  function durationTicks(ctx,total,d0,d1,xL,xR,top,labelEdge=xR) {
    if (!(total>0)) return;
    const span=(d1-d0)*total, step=X.niceStep(Math.max(span,1e-6),Math.max(2,(xR-xL)/110));
    for (let t=Math.ceil(d0*total/step)*step;t<=d1*total;t+=step) {
      const x=xL+(t/total-d0)/(d1-d0)*(xR-xL);
      const label=t===0 ? '0' : step>=1000 ? X.round3(t/1000)+' s' : X.fmtSpan(t,step);
      ctx.fillRect(Math.round(x),top-5,1,5);
      const w=X.textWidth(label,11,400);
      ctx.fillText(label,x+3+w>labelEdge ? x-3-w : x+3,top-8);
    }
  }

  function mini(c,w,h,chart,ext,color,T,strip=null) {
    const rh=(h-6)/Math.max(1,chart.maxDepth+1);
    const width=Math.max(1,Math.ceil(w)), height=Math.max(1,Math.ceil(h-6));
    const pixels = new Int32Array(width * height).fill(-1), weights = new Float32Array(pixels.length);
    // Many call paths occupy the same minimap pixel. Paint its widest contributor once.
    chart.rects.forEach((rc, k) => {
      const y = Math.min(height - 1, Math.floor(rc.depth * rh)), a = Math.max(0, Math.floor(rc.x0 / ext * width));
      const b = Math.min(width, Math.max(a + 1, Math.ceil(rc.x1 / ext * width))), weight = rc.x1 - rc.x0;
      for (let x = a; x < b; x++) { const p = y * width + x; if (weight > weights[p]) { weights[p] = weight; pixels[p] = k; } }
    });
    for (let y = 0; y < height; y++) for (let x = 0; x < width;) {
      const k = pixels[y * width + x];
      let end = x + 1;
      while (end < width && pixels[y * width + end] === k) end++;
      if (k >= 0) {
        const bar=chart.rects[k], h=Math.max(1,rh-.5);
        if (strip) visitStrip(strip,x/w*ext,end/w*ext,(a,b,part)=>{
          c.fillStyle=T.cols[part] ?? T.unowned; c.fillRect(a/ext*w,3+y,(b-a)/ext*w,h);
        });
        else { c.fillStyle=color(bar.node,T); c.fillRect(x,3+y,end-x,h); }
      }
      x = end;
    }
  }
  // Color changes and frame boundaries share a device-pixel grid. Only touching
  // frames on the same row get a separator. Recorded rows can arrive in either order.
  function frameEdges(ctx) {
    const {a:density,e:offset}=ctx.getTransform(), width=ctx.canvas.width;
    const pixel=x=>Math.ceil(x*density+offset-.5);
    const css=x=>(x-offset)/density;
    const snap=x=>css(pixel(x));
    const ends=new Set();
    let lines;
    function edge(row,x,side,y,h) {
      if (x<=0 || x>=width) return;
      // A start and an end have opposite signs at the same row and column.
      const key=side*(row*width+x);
      if (ends.has(-key)) {
        (lines ||= new Path2D()).rect(css(x)-.5,y,1,h);
      } else ends.add(key);
    }
    function add(row,left,right,y,h) {
      // Keep short events visible, including isolated single-pixel ticks.
      if (right-left<=3*density) return;
      edge(row,left,1,y,h);
      edge(row,right,-1,y,h);
    }
    function draw(background) {
      if (!lines) return;
      ctx.fillStyle=background;
      ctx.fill(lines);
    }
    return {density,offset,pixel,css,snap,add,draw};
  }
  function rows(ctx,chart,{d0,d1,xL,xR,y0,top,bottom},style,T) {
    const rowHeight=style.rowHeight || ROWH, edges=frameEdges(ctx);
    const scale=(xR-xL)/(d1-d0), X_=d=>xL+(d-d0)*scale, strip=style.strip;
    ctx.textBaseline='middle';
    ctx.font = `500 11px ${X.SANS}`;
    const first=Math.max(0,Math.floor((top-y0)/rowHeight));
    for (let depth=first; depth<chart.levels.length && y0+depth*rowHeight<=bottom; depth++) {
      const line=chart.levels[depth] || [];
      let lo=0, hi=line.length, lastPixel=-Infinity;
      while (lo<hi) {
        const mid=(lo+hi)>>>1;
        if (line[mid].x1<d0) lo=mid+1; else hi=mid;
      }
      for (let k=lo; k<line.length && line[k].x0<=d1; k++) {
        const rc=line[k];
        const sx = X_(rc.x0), ex = X_(rc.x1);
        const bw = ex - sx;
        const x0=edges.pixel(sx), x1=edges.pixel(ex);
        if (x1===x0) { if (x0===lastPixel) continue; lastPixel=x0; }
        const y = y0 + rc.depth * rowHeight;

        const node = rc.node, color = style.color(node,T);
        // Asynchronous spans hollow, as in the flame chart.
        const hollow = node.async && bw >= 4, fill = hollow ? X.mix(color,T.bg,.8) : color;
        ctx.globalAlpha = style.dim != null && node.name !== style.dim ? 0.3 : 1;
        edges.add(depth,x0,x1,y,rowHeight-1);
        if (strip) {
          const start=Math.max(rc.x0,d0), end=Math.min(rc.x1,d1);
          visitStrip(strip,start,end,(a,b,part)=>{
            const tint=T.cols[part] ?? T.unowned;
            ctx.fillStyle=hollow ? shade(T,tint) : tint;
            const left=edges.snap(X_(a)), right=edges.snap(X_(b));
            if (right>left) ctx.fillRect(left,y,right-left,rowHeight-1);
            else if (x1===x0) ctx.fillRect(left,y,1/edges.density,rowHeight-1);
          });
        } else {
          ctx.fillStyle = fill;
          ctx.fillRect(edges.css(x0),y,Math.max(1,x1-x0)/edges.density,rowHeight-1);
        }
        if (hollow) { ctx.strokeStyle = color; ctx.lineWidth = 1.2; ctx.strokeRect(sx + 0.6, y + 0.6, Math.max(1, bw - 1.2), rowHeight - 2.2); }
        if (node.name===style.selected && bw>=3) {
          ctx.strokeStyle=T.ink; ctx.lineWidth=1.5;
          ctx.strokeRect(sx+.75,y+.75,bw-1.5,rowHeight-2.5);
        }
        // The top bar is all the compilations merged, or the selected one: named as by time. A track's top bar too narrow
        // for its name has it after the bar.
        const label=style.label ? style.label(node) : node.name;
        const tx = Math.max(sx, xL) + 4, room = Math.min(ex, xR) - tx - 3;
        if (node.async && node.depth === 0 && X.textWidth(label, 11, 500) > room) {
          ctx.fillStyle = T.muted;
          ctx.fillText(label, Math.max(ex, xL) + 6, y + rowHeight / 2);
        } else if (bw > 26) {
          const t = room > 14 ? X.fitText(label, 11, 500, room) : '';
          if (t && strip) barText(ctx,t,tx,y+rowHeight/2,fill);
          else if (t) { ctx.fillStyle=ink(fill); ctx.fillText(t,tx,y+rowHeight/2); }
        }
        ctx.globalAlpha = 1;
        style.frame?.(rc,sx,ex,y);
      }
    }
    edges.draw(T.bg);
  }

  X.flamePaint={rows,frameEdges,mini,axisLine,durationTicks,barText,shade,rowHeight:ROWH,axisHeight:AXIS};
})();
