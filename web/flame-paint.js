// Canvas rendering shared by merged flame graphs, comparisons and the path editor.
(function () {
  'use strict';
  const X=window.TX,{visitStrip}=X.flameGeometry;
  const ROWH=15, AXIS=26;
  let palette, trackFills;
  const labelInk = new Map();
  function phaseColor(node,T) {
    if (node.depth===0 && !node.async) return T.flameRoot;
    return T.cols[node.part] ?? T.unowned;
  }
  function shade(T,color) {
    if (palette!==T) { palette=T; trackFills=new Map(); }
    if (!trackFills.has(color)) trackFills.set(color,X.mix(color,T.bg,0.8));
    return trackFills.get(color);
  }
  function ink(fill) {
    if (!labelInk.has(fill)) labelInk.set(fill,X.inkOn(fill));
    return labelInk.get(fill);
  }
  // Paint text once, changing ink exactly at a background boundary. Most
  // labels need one color, even when several phases run beneath them.
  function labelPaint(ctx,left,right) {
    if (right-left<=26) return null;
    let last,gradient;
    return {
      band(x,color) {
        const next=ink(color);
        if (next===last || x>=right) return;
        if (last && x>left) {
          gradient ||= ctx.createLinearGradient(left,0,right,0);
          const edge=(x-left)/(right-left);
          gradient.addColorStop(edge,last);
          gradient.addColorStop(edge,next);
        }
        last=next;
      },
      draw(text,x,y,fallback) {
        ctx.fillStyle=gradient || last || ink(fallback);
        ctx.fillText(text,x,y);
      }
    };
  }
  // Stroke inside the painted rectangle, including a clipped end. A
  // narrow selection occupies exactly its visible pixels.
  function outline(ctx,left,right,y,h,color,width=1.5) {
    if (right<=left || h<=0) return;
    if (right-left<=width || h<=width) {
      ctx.fillStyle=color;
      ctx.fillRect(left,y,right-left,h);
    } else {
      ctx.strokeStyle=color;
      ctx.lineWidth=width;
      ctx.strokeRect(left+width/2,y+width/2,right-left-width,h-width);
    }
  }

  function axisLine(ctx,xL,xR,top,T) {
    ctx.strokeStyle=T.line;
    ctx.beginPath();ctx.moveTo(xL,top-.5);ctx.lineTo(xR,top-.5);ctx.stroke();
    ctx.font='400 11px '+X.SANS;ctx.fillStyle=T.muted;ctx.textBaseline='alphabetic';
  }
  function durationTicks(ctx,total,d0,d1,xL,xR,top,labelEdge=xR) {
    if (!(total>0)) return;
    const span=(d1-d0)*total, step=X.niceStep(Math.max(span,1e-6),Math.max(2,(xR-xL)/110));
    for (const t of X.gridTicks(d0*total,d1*total,step)) {
      const x=xL+(t/total-d0)/(d1-d0)*(xR-xL);
      const label=t===0 ? '0' : step>=1000 ? X.round3(t/1000)+' s' : X.fmtSpan(t,step);
      ctx.fillRect(Math.round(x),top-5,1,5);
      const w=X.textWidth(label,11,400);
      ctx.fillText(label,x+3+w>labelEdge ? x-3-w : x+3,top-8);
    }
  }

  function mini(c,w,h,chart,ext,color,T,strip=null) {
    const {rh,width,height,pixels}=X.tasks.finish(X.flameGeometry.miniSteps(chart,ext,w,h));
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
        (lines ||= []).push(css(x)-.5,y,h);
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
      for (let j=0;j<lines.length;j+=3) ctx.fillRect(lines[j],lines[j+1],1,lines[j+2]);
    }
    return {density,offset,pixel,css,snap,add,draw};
  }
  // Reuse a single physical scanline. A zero index is transparent and all
  // other indices select a frame. Convert to RGBA in place before drawing.
  let scan;
  function denseRow(ctx,line,first,y,h,edges,d0,d1,xL,scale,style,T) {
    const width=ctx.canvas.width;
    if (!scan || scan.image.width!==width) {
      const canvas=document.createElement('canvas');
      canvas.width=width;canvas.height=1;
      const c=X.chartContext(canvas),image=c.createImageData(width,1);
      scan={canvas,c,image,pixels:new Uint32Array(image.data.buffer),rgb:new Map()};
    }
    const {canvas,c,image,pixels,rgb}=scan;
    const wide=X.flameGeometry.pixelRow(line,first,d0,d1,xL,scale,edges.density,edges.offset,pixels);
    const strip=style.strip;
    for (let x=0;x<width;x++) if (pixels[x]) {
      const bar=line[pixels[x]-1], node=bar.node;
      let fill;
      if (strip) {
        // Pick the band covering this device pixel. A collapsed frame
        // contributes its final band, exactly as it does in visitStrip.
        let lo=0, hi=strip.length;
        while (lo<hi) {
          const mid=(lo+hi)>>>1, end=strip[mid].end;
          if (end<bar.x1 && edges.pixel(xL+(end-d0)*scale)<=x) lo=mid+1; else hi=mid;
        }
        fill=T.cols[strip[lo]?.part] ?? T.unowned;
      } else fill=style.color(node,T);
      let packed=rgb.get(fill);
      if (packed===undefined) {
        packed=new Uint32Array(new Uint8ClampedArray([...X.rgb(fill),255]).buffer)[0];
        rgb.set(fill,packed);
      }
      pixels[x]=packed;
      if (dimmed(node,style)) image.data[x*4+3]=77;
    }
    c.putImageData(image,0,0);
    ctx.save();ctx.imageSmoothingEnabled=false;
    ctx.drawImage(canvas,edges.css(0),y,width/edges.density,h);
    ctx.restore();
    return wide;
  }
  function dimmed(node,style) {
    return style.search ? !node.name?.toLowerCase().includes(style.search) : style.dim!=null && node.name!==style.dim;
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
      let frames=line;
      const threshold=2*ctx.canvas.width;
      if (depth>0 && line[lo+threshold]?.x0<=d1) {
        const y=y0+depth*rowHeight;
        frames=denseRow(ctx,line,lo,y,rowHeight-1,edges,d0,d1,xL,scale,style,T);
        lo=0;
      }
      for (let k=lo; k<frames.length && frames[k].x0<=d1; k++) {
        const rc=frames[k];
        const sx = X_(rc.x0), ex = X_(rc.x1);
        const bw = ex - sx;
        const x0=edges.pixel(sx), x1=edges.pixel(ex);
        if (x1===x0) { if (x0===lastPixel) continue; lastPixel=x0; }
        const y = y0 + rc.depth * rowHeight;

        const node = rc.node, color = style.color(node,T);
        // Asynchronous spans hollow, as in the flame chart.
        const hollow = node.async && bw >= 4, fill = hollow ? shade(T,color) : color;
        ctx.globalAlpha = dimmed(node,style) ? 0.3 : 1;
        edges.add(depth,x0,x1,y,rowHeight-1);
        const left=Math.max(xL,edges.css(x0)), right=Math.min(xR,edges.css(Math.max(x0+1,x1)));
        if (right<=left) {ctx.globalAlpha=1;continue;}
        const text=strip ? labelPaint(ctx,left,right) : null;
        if (strip) {
          const start=Math.max(rc.x0,d0), end=Math.min(rc.x1,d1);
          visitStrip(strip,start,end,(a,b,part)=>{
            const tint=T.cols[part] ?? T.unowned;
            const paint=hollow ? shade(T,tint) : tint;
            ctx.fillStyle=paint;
            const left=edges.snap(X_(a)), right=edges.snap(X_(b));
            if (right>left) {
              text?.band(left,paint);
              ctx.fillRect(left,y,right-left,rowHeight-1);
            }
            else if (x1===x0) ctx.fillRect(left,y,1/edges.density,rowHeight-1);
          });
        } else {
          ctx.fillStyle = fill;
          ctx.fillRect(left,y,right-left,rowHeight-1);
        }
        if (hollow) outline(ctx,left,right,y,rowHeight-1,color,1.2);
        if ((rc===style.found || node.name===style.selected) && bw>=3)
          outline(ctx,left,right,y,rowHeight-1,T.ink);
        // The top bar is all the compilations merged, or the selected one: named as by time. A track's top bar too narrow
        // for its name has it after the bar.
        const label=style.label ? style.label(node) : node.name;
        const tx = Math.max(sx, xL) + 4, room = Math.min(ex, xR) - tx - 3;
        if (node.async && node.depth === 0 && X.textWidth(label, 11, 500) > room) {
          ctx.fillStyle = T.muted;
          ctx.fillText(label, Math.max(ex, xL) + 6, y + rowHeight / 2);
        } else if (bw > 26) {
          const t = room > 14 ? X.fitText(label, 11, 500, room) : '';
          if (t && text) text.draw(t,tx,y+rowHeight/2,fill);
          else if (t) { ctx.fillStyle=ink(fill); ctx.fillText(t,tx,y+rowHeight/2); }
        }
        ctx.globalAlpha = 1;
        style.frame?.(rc,sx,ex,y);
      }
    }
    edges.draw(T.bg);
  }

  X.flamePaint={rows,phaseColor,frameEdges,mini,axisLine,durationTicks,labelPaint,outline,shade,rowHeight:ROWH,axisHeight:AXIS};
})();
