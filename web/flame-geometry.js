// Frame positions shared by the timeline, profiles and path editors.
(function () {
  'use strict';
  // Give each unit the first lane whose previous unit has ended. A
  // subtree stores its earliest end, so the search stays logarithmic
  // when thousands of concurrent units share the same wall clock.
  function laneAllocator() {
    let size=1, ends=new Float64Array(2).fill(-Infinity);
    return (start,end)=>{
      if (ends[1]>start) {
        const next=new Float64Array(4*size).fill(-Infinity);
        next.set(ends.subarray(size),size*2);
        size*=2;
        for (let k=size-1;k>0;k--) next[k]=Math.min(next[k*2],next[k*2+1]);
        ends=next;
      }
      let k=1;
      while (k<size) {
        k*=2;
        if (ends[k]>start) k++;
      }
      const lane=k-size;
      ends[k]=end;
      for (k>>=1;k;k>>=1) {
        const first=Math.min(ends[k*2],ends[k*2+1]);
        if (first===ends[k]) break;
        ends[k]=first;
      }
      return lane;
    };
  }

  // Both timeline painters need the same chronological row numbers per depth.
  // The input is parent-first and is usually already ordered by time.
  function* timeIndexSteps(flat,flow,wide=false) {
    const {root,depth,mainDepth,timeOrder}=flow;
    const offsets=new Uint32Array(mainDepth+2);
    for (let r=0;r<root.length;r++) {
      if (r && !(r&65535)) yield;
      if (!root[r]) offsets[depth[r]+1]++;
    }
    for (let d=1;d<offsets.length;d++) offsets[d]+=offsets[d-1];
    const Rows=root.length<=65536 ? Uint16Array : Uint32Array;
    const rows=new Rows(offsets.at(-1)), widths=new Float64Array(mainDepth+1);
    const ends=new Float64Array(mainDepth+1).fill(-Infinity);
    const reach=wide ? new flow.lo.constructor(rows.length) : null;
    let disjoint=true;
    // Append in chronological order, including prefix ends for a wide
    // unit. Each offset advances to its bucket's end.
    for (let j=0;j<root.length;j++) {
      if (j && !(j&65535)) yield;
      const r=timeOrder ? timeOrder[j] : j;
      if (root[r]) continue;
      const d=depth[r], start=flat[r*5+2], dur=flat[r*5+3], k=offsets[d]++;
      rows[k]=r;
      if (start<ends[d]) disjoint=false;
      widths[d]=Math.max(widths[d],dur);
      ends[d]=Math.max(ends[d],start+dur);
      if (reach) reach[k]=ends[d];
    }
    offsets.copyWithin(1,0);
    offsets[0]=0;
    return {rows,offsets,disjoint,widths,reach};
  }
  const timeIndex=(flat,flow,wide)=>window.TX.tasks.finish(timeIndexSteps(flat,flow,wide));

  // Only a wide or selected unit needs prefix ends. Overlapping siblings
  // may start offscreen and still reach the visible clock range.
  function* prefixEnds({rows,offsets},flat,Time) {
    const reach=new Time(rows.length);
    for (let d=0;d+1<offsets.length;d++) {
      let end=-Infinity;
      for (let k=offsets[d];k<offsets[d+1];k++) {
        if (k && !(k&65535)) yield;
        const j=rows[k]*5;
        reach[k]=end=Math.max(end,flat[j+2]+flat[j+3]);
      }
    }
    return reach;
  }
  function firstReaching(reach,lo,hi,t) {
    while (lo<hi) {
      const mid=(lo+hi)>>>1;
      if (reach[mid]<t) lo=mid+1; else hi=mid;
    }
    return lo;
  }
  // Bracket the next column locally before bisecting. Compare in exactly
  // the same pixel coordinates as the painter. Inverting the transform
  // can drop an event that starts on a fractional device-pixel boundary.
  function nextPixel(reach,k,end,a,scale,density,offset,boundary) {
    let lo=k+1, hi=k+4, step=4;
    while (hi<end && (a+reach[hi]*scale/1000)*density+offset<boundary) {
      lo=hi+1;
      step*=4;
      hi+=step;
    }
    if (lo===k+1) return lo;
    hi=Math.min(hi,end);
    while (lo<hi) {
      const mid=(lo+hi)>>>1;
      if ((a+reach[mid]*scale/1000)*density+offset<boundary) lo=mid+1; else hi=mid;
    }
    return lo;
  }
  function* visibleRows(sp,a,scale,first,last,left,right,density,offset) {
    const {flat,flow}=sp, index=sp.index ||= timeIndex(flat,flow,true);
    const {rows,offsets}=index;
    const reach=index.reach ||= window.TX.tasks.finish(prefixEnds(index,flat,flow.lo.constructor));
    const lo=(left-a)*1000/scale, hi=(right-a)*1000/scale;
    for (let d=first;d<last && d+1<offsets.length;d++) {
      const end=offsets[d+1];
      let lastPixel;
      for (let k=firstReaching(reach,offsets[d],end,lo);k<end;k++) {
        const r=rows[k], j=r*5, start=flat[j+2], width=flat[j+3];
        if (start>hi) break;
        if (start+width<lo) continue;
        if (width*scale*density<1000) {
          const pixel=Math.floor((a+start*scale/1000)*density+offset);
          // Keep the first tick in this pixel. Skip only a run entirely
          // inside it, so even an overlapping wider frame still paints.
          k=nextPixel(reach,k,end,a,scale,density,offset,pixel+1)-1;
          if (pixel===lastPixel) continue;
          lastPixel=pixel;
        }
        yield r;
      }
    }
    yield* flow.asyncRows;
  }
  // Match the full scan exactly. A span covering a pixel center wins.
  // Otherwise the first small event whose midpoint falls there is a tick.
  function sampleRows({rows,offsets},flat,origin,scale,first,last,start,stop) {
    const picked=[];
    for (let d=first;d<last && d+1<offsets.length;d++) {
      const begin=offsets[d], end=offsets[d+1];
      if (end===begin) continue;
      let previous=-1;
      for (let x=start;x<stop;x++) {
        let lo=begin,hi=end;
        while (lo<hi) {
          const mid=(lo+hi)>>>1, j=rows[mid]*5;
          if (origin+flat[j+2]*scale+flat[j+3]*scale<=x+.5) lo=mid+1; else hi=mid;
        }
        if (lo<end && origin+flat[rows[lo]*5+2]*scale<=x+.5) {
          if (previous!==lo) picked.push(rows[lo]);
          previous=lo;
          continue;
        }
        lo=begin;hi=end;
        while (lo<hi) {
          const mid=(lo+hi)>>>1, j=rows[mid]*5;
          if (origin+flat[j+2]*scale+flat[j+3]*scale/2<x) lo=mid+1; else hi=mid;
        }
        for (;lo<end;lo++) {
          const j=rows[lo]*5, a=origin+flat[j+2]*scale, width=flat[j+3]*scale;
          if (a+width/2>=x+1) break;
          const x0=Math.max(start,Math.ceil(a-.5)), x1=Math.min(stop,Math.ceil(a+width-.5));
          if (x1<=x0) {picked.push(rows[lo]);break;}
        }
      }
    }
    return picked;
  }
  // Allocate each bar once and sort on its measured weight. The preorder
  // keeps children together for the ownership strip, including deep stacks.
  // A tree with a dedicated node per occurrence may supply its own bars.
  // Only x0 and x1 are written, all other fields are read-only.
  function* chartSteps(nodes, root, weight, scale, tieBreak,
                      bar=(k,w)=>({x0:0,x1:Infinity,k,w,node:nodes[k],depth:nodes[k].depth})) {
    const rects=[],levels=[];
    let width=0;
    const order=(a,b)=>b.w-a.w || (tieBreak ? tieBreak(a.k,b.k) : 0);
    const stack=[bar(root,0)], scales=[scale];
    let visited=0;
    while (stack.length) {
      if ((++visited&16383)===0) yield;
      const current=stack.pop(), sc=scales.pop(), {x0,x1,w,node,depth}=current;
      if (depth>=0) {
        rects.push(current);
        (levels[depth] ||= []).push(current);
        width=Math.max(width,x1);
      }
      const kids=node.kids;
      if (!kids?.size && !kids?.length) continue;
      if (kids.length===1) {
        const k=kids[0], value=weight(k);
        if (!(value>0)) continue;
        const child=bar(k,value);
        child.x0=x0;
        child.x1=depth>=0 && value>=w ? x1 : Math.min(x1,x0+value*sc);
        stack.push(child);
        scales.push(depth>=0 && value>w ? sc*(w/value) : sc);
        continue;
      }
      let children=[];
      let sum=0;
      // One caller can have hundreds of thousands of distinct children.
      // Bound the work inside that caller as well as between parents.
      for (const k of kids.values()) {
        if (!(++visited&8191)) yield;
        const value=weight(k);
        if (value>0) {children.push(bar(k,value));sum+=value;}
      }
      if (children.length>1) children=yield* window.TX.rows.sortSteps(children,order);
      // Overlapping children share the width of their parent. Pin the
      // final edge to the parent's end to avoid gaps from rounding.
      const inner=depth>=0 && sum>w ? sc*(w/sum) : sc;
      let x=x0;
      for (const child of children) {
        if (!(++visited&16383)) yield;
        child.x0=x;
        child.x1=x=Math.min(x1,x+child.w*inner);
      }
      if (children.length && depth>=0 && sum>=w) children.at(-1).x1=x1;
      for (let j=children.length-1;j>=0;j--) {
        if (!(++visited&16383)) yield;
        stack.push(children[j]);scales.push(inner);
      }
    }
    yield* packLevels(levels);
    return {rects,levels,maxDepth:levels.length-1,width};
  }
  // Pack large rows while the builder can yield. Deferring the copy
  // until the first draw blocks input on graphs with many siblings.
  function* packLevels(levels) {
    for (let d=1;d<levels.length;d++) {
      if (!(d&16383)) yield;
      if (levels[d]?.length>=8192) yield* packSteps(levels[d]);
    }
  }
  const chartTree=(...args)=>window.TX.tasks.finish(chartSteps(...args));

  // The widest contributor to each overview pixel depends on the full
  // chart bounds, never the active zoom or tint. A deep chain can draw
  // every pixel on every level, so bound the work by covered width too.
  function* miniSteps(chart,extent,w,h) {
    const stored=chart.overview;
    if (stored && stored.extent===extent && stored.w===w && stored.h===h) return stored;
    const rh=(h-6)/Math.max(1,chart.maxDepth+1);
    const width=Math.max(1,Math.ceil(w)), height=Math.max(1,Math.ceil(h-6));
    const pixels=new Int32Array(width*height).fill(-1), weights=new Float32Array(pixels.length);
    let budget=65536;
    for (let k=0;k<chart.rects.length;k++) {
      const {x0,x1,depth}=chart.rects[k];
      const y=Math.min(height-1,Math.floor(depth*rh)), a=Math.max(0,Math.floor(x0/extent*width));
      const b=Math.min(width,Math.max(a+1,Math.ceil(x1/extent*width))), weight=x1-x0;
      if ((budget-=b-a+7)<0) {yield;budget=65536;}
      for (let x=a;x<b;x++) {
        const p=y*width+x;
        if (weight>weights[p]) {weights[p]=weight;pixels[p]=k;}
      }
    }
    return chart.overview={extent,w,h,rh,width,height,pixels};
  }

  // Siblings never overlap in a merged graph. The original geometry stays
  // available for hit testing, including frames smaller than one pixel.
  function frameAt(line,x,tolerance=0) {
    if (!line) return;
    let lo=0, hi=line.length;
    while (lo<hi) {
      const mid=(lo+hi)>>>1;
      if (line[mid].x1<=x) lo=mid+1; else hi=mid;
    }
    if (line[lo]?.x0<=x+tolerance) return line[lo];
    if (tolerance && line[lo-1]?.x1>=x-tolerance) return line[lo-1];
  }

  // In a dense level, painting every subpixel frame separately can cost
  // two canvas operations per device pixel. Store the winning frame instead.
  // A center sample covers a tick. If no frame covers the center, the first
  // collapsed frame wins. Wider frames retain their labels and separators.
  const coordinates=new WeakMap();
  function* packSteps(line) {
    const bounds=new Float64Array(2*line.length);
    for (let k=0;k<line.length;k++) {
      if (k && !(k&8191)) yield;
      bounds[2*k]=line[k].x0;
      bounds[2*k+1]=line[k].x1;
    }
    coordinates.set(line,bounds);
    return bounds;
  }
  function pixelRow(line,first,d0,d1,xL,scale,density,offset,pixels) {
    const bounds=coordinates.get(line) || window.TX.tasks.finish(packSteps(line));
    pixels.fill(0);
    const wide=[];
    for (let k=first;k<line.length && bounds[2*k]<=d1;k++) {
      const a=xL+(bounds[2*k]-d0)*scale;
      const b=xL+(bounds[2*k+1]-d0)*scale;
      const x0=Math.ceil(a*density+offset-.5), x1=Math.ceil(b*density+offset-.5);
      if (b-a>=3 || x1-x0>3*density || bounds[2*k]<d0 || bounds[2*k+1]>d1) {wide.push(line[k]);continue;}
      if (x1===x0) {
        if (x0>=0 && x0<pixels.length && !pixels[x0]) pixels[x0]=k+1;
      } else {
        for (let x=Math.max(0,x0);x<x1 && x<pixels.length;x++) pixels[x]=k+1;
      }
    }
    return wide;
  }

  // A merged graph has no common clock. Pack children in graph order, then use
  // the measured phase mix left over for the parent's own width. One strip per
  // track gives every ancestor (and the minimap) the same horizontal boundaries.
  function* phaseStripSteps(chart,h) {
    if (chart.strip) return chart.strip;
    const runs=[], pending=[];
    let cursor=0,visited=0;
    const eachPart=(node,visit)=>node.eachPart ? node.eachPart(visit) : node.mix?.forEach(visit);
    function append(end,part) {
      const last=runs.at(-1);
      if (last?.part===part) last.end=end;
      else runs.push({end,part});
    }
    function* finishMixed(bar,x) {
      const self=new Map();
      eachPart(bar.node,(us,part)=>self.set(part,us));
      const subtract=(us,part)=>self.set(part,(self.get(part)||0)-us);
      for (const child of bar.node.kids.values()) {
        if (!(++visited&8191)) yield;
        eachPart(h.nodes[child],subtract);
      }
      const parts=[...self].filter(([,us])=>us>0).sort(([a],[b])=>a-b);
      const total=parts.reduce((sum,[,us])=>sum+us,0), width=bar.x1-x;
      if (!total) append(bar.x1,bar.node.part);
      for (let j=0;j<parts.length;j++) {
        const [part,us]=parts[j];
        x=Math.min(bar.x1,x+width*us/total);
        append(j===parts.length-1 ? bar.x1 : x,part);
      }
    }
    // Chart order is preorder. The last child's end is the start of its
    // parent's self time. A final step at depth zero closes the last stack.
    for (let i=0;i<=chart.rects.length;i++) {
      if (!(++visited&8191)) yield;
      const next=chart.rects[i];
      while (pending.length>(next?.depth || 0)) {
        if (!(++visited&8191)) yield;
        const bar=pending.pop();
        if (cursor<bar.x1) {
          const part=bar.node.solidPart;
          if (part===undefined) yield* finishMixed(bar,cursor);
          else append(bar.x1,part);
        }
        cursor=bar.x1;
      }
      if (next) {pending.push(next);cursor=next.x0;}
    }
    chart.strip=runs;
    return runs;
  }
  const phaseStrip=(...args)=>window.TX.tasks.finish(phaseStripSteps(...args));
  function visitStrip(strip,start,end,draw) {
    let lo=0, hi=strip.length;
    while (lo<hi) {
      const mid=(lo+hi)>>>1;
      if (strip[mid].end<=start) lo=mid+1; else hi=mid;
    }
    for (let j=lo;j<strip.length && start<end;j++) {
      const stop=Math.min(end,strip[j].end);
      if (stop>start) draw(start,stop,strip[j].part);
      start=stop;
    }
  }

  window.TX.flameGeometry = {laneAllocator,timeIndex,timeIndexSteps,visibleRows,sampleRows,chartTree,chartSteps,packLevels,miniSteps,frameAt,pixelRow,phaseStrip,phaseStripSteps,visitStrip};
})();
