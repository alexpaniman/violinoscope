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

  // A narrow compilation can represent thousands of spans in one pixel.
  // Store row numbers by depth only for units that benefit from sampling.
  // If siblings overlap or arrive out of order, use the general painter.
  function sampleIndex(flat,flow) {
    const {root,depth,mainDepth}=flow;
    const offsets=new Uint32Array(mainDepth+2), ends=new Float64Array(mainDepth+1).fill(-Infinity);
    for (let r=0;r<root.length;r++) if (!root[r]) {
      const d=depth[r], a=flat[r*5+2];
      if (a<ends[d]) return null;
      ends[d]=a+flat[r*5+3];
      offsets[d]++;
    }
    for (let d=1;d<offsets.length;d++) offsets[d]+=offsets[d-1];
    const Rows=root.length<=65536 ? Uint16Array : Uint32Array;
    const rows=new Rows(offsets.at(-1));
    for (let r=root.length-1;r>=0;r--) if (!root[r]) rows[--offsets[depth[r]]]=r;
    return {rows,offsets};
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
  function* chartSteps(nodes, root, weight, scale, tieBreak) {
    const rects=[],levels=[];
    let width=0;
    const bar=(k,w)=>({x0:0,x1:Infinity,k,w,node:nodes[k],depth:nodes[k].depth});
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
      if (!node.kids?.size && !node.kids?.length) continue;
      if (node.kids.length===1) {
        const k=node.kids[0], value=weight(k);
        if (!(value>0)) continue;
        const child=bar(k,value);
        child.x0=x0;
        child.x1=depth>=0 && value>=w ? x1 : Math.min(x1,x0+value*sc);
        stack.push(child);
        scales.push(depth>=0 && value>w ? sc*(w/value) : sc);
        continue;
      }
      const children=[];
      let sum=0;
      for (const k of node.kids.values()) {
        const value=weight(k);
        if (value>0) {children.push(bar(k,value));sum+=value;}
      }
      if (children.length>1) children.sort(order);
      // Overlapping children share the width of their parent. Pin the
      // final edge to the parent's end to avoid gaps from rounding.
      const inner=depth>=0 && sum>w ? sc*(w/sum) : sc;
      let x=x0;
      for (const child of children) {
        child.x0=x;
        child.x1=x=Math.min(x1,x+child.w*inner);
      }
      if (children.length && depth>=0 && sum>=w) children.at(-1).x1=x1;
      for (let j=children.length-1;j>=0;j--) {stack.push(children[j]);scales.push(inner);}
    }
    return {rects,levels,maxDepth:levels.length-1,width};
  }
  const chartTree=(...args)=>window.TX.tasks.finish(chartSteps(...args));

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
  function pixelRow(line,first,d0,d1,xL,scale,density,offset,pixels) {
    let bounds=coordinates.get(line);
    if (!bounds) {
      bounds=new Float64Array(2*line.length);
      for (let k=0;k<line.length;k++) {
        bounds[2*k]=line[k].x0;
        bounds[2*k+1]=line[k].x1;
      }
      coordinates.set(line,bounds);
    }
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
  function phaseStrip(chart,h) {
    if (chart.strip) return chart.strip;
    const runs=[], mix=k=>h.nodes[k].mix, pending=[];
    let cursor=0;
    function append(end,part) {
      const last=runs.at(-1);
      if (last?.part===part) last.end=end;
      else runs.push({end,part});
    }
    function finish(bar,x) {
      if (x<bar.x1) {
        const solid=bar.node.solidPart;
        if (solid!==undefined) {
          append(bar.x1,solid);
          return bar.x1;
        }
        const own=mix(bar.k);
        if (!bar.node.kids.size && !bar.node.kids.length && own?.size===1) {
          append(bar.x1,own.keys().next().value);
          return bar.x1;
        }
        const self=new Map(own);
        for (const child of bar.node.kids.values())
          for (const [part,us] of mix(child) || []) self.set(part,(self.get(part)||0)-us);
        const parts=[...self].filter(([,us])=>us>0).sort(([a],[b])=>a-b);
        const total=parts.reduce((sum,[,us])=>sum+us,0), width=bar.x1-x;
        if (!total) append(bar.x1,bar.node.part);
        for (let j=0;j<parts.length;j++) {
          const [part,us]=parts[j];
          x=Math.min(bar.x1,x+width*us/total);
          append(j===parts.length-1 ? bar.x1 : x,part);
        }
      }
      return bar.x1;
    }
    // Chart order is preorder. The last child's end is the start of its
    // parent's self time. Keep this stack off the JS call stack.
    for (const bar of chart.rects) {
      while (pending.length>bar.depth) cursor=finish(pending.pop(),cursor);
      pending.push(bar);
      cursor=bar.x0;
    }
    while (pending.length) cursor=finish(pending.pop(),cursor);
    chart.strip=runs;
    return runs;
  }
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

  window.TX.flameGeometry = {laneAllocator,sampleIndex,sampleRows,chartTree,chartSteps,frameAt,pixelRow,phaseStrip,visitStrip};
})();
