// Shared frame positions for the profile and the phase picker.
(function () {
  'use strict';
  // A chart: each node as wide as its weight, children heaviest first, squeezed into their parent where they ran
  // beside each other and together outweigh it.
  function chartTree(nodes, root, weight, scale) {
    const rects = [], levels = [];
    let maxDepth = -1;
    const lay = (k, x0, sc, end) => {
      const node = nodes[k];
      if (node.depth >= 0) {
        const bar = { x0, x1: end, depth: node.depth, node, k, w: weight(k) };
        rects.push(bar);
        (levels[node.depth] ||= []).push(bar);
        maxDepth = Math.max(maxDepth, node.depth);
      }
      const list = [...node.kids.values()].filter((j) => weight(j) > 0).sort((a, b) => weight(b) - weight(a));
      const sum = list.reduce((acc, j) => acc + weight(j), 0);
      const inner = node.depth >= 0 && sum > weight(k) ? weight(k) / sum : 1;
      let x = x0;
      const childScale=sc*inner;
      for (let i=0;i<list.length;i++) {
        const j=list[i], fillsParent=node.depth>=0 && i===list.length-1 && sum>=weight(k);
        const next=fillsParent ? end : Math.min(end,x+weight(j)*childScale);
        lay(j,x,childScale,next);
        x=next;
      }
    };
    lay(root, 0, scale, Infinity);
    return { rects, levels, maxDepth, width: rects.reduce((m, rc) => Math.max(m, rc.x1), 0) };
  }

  // A merged graph has no common clock. Pack children in graph order, then use
  // the measured phase mix left over for the parent's own width. One strip per
  // track gives every ancestor (and the minimap) the same horizontal boundaries.
  function phaseStrip(chart,h) {
    if (chart.strip) return chart.strip;
    const runs=[], mix=k=>h.mix ? h.mix(k) : h.nodes[k].mix;
    let index=0;
    function append(end,part) {
      const last=runs.at(-1);
      if (last?.part===part) last.end=end;
      else runs.push({end,part});
    }
    function visit() {
      const bar=chart.rects[index++];
      let x=bar.x0;
      while (index<chart.rects.length && chart.rects[index].depth>bar.depth) x=visit();
      if (x<bar.x1) {
        const self=new Map(mix(bar.k));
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
    while (index<chart.rects.length) visit();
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

  window.TX.flameGeometry = {chartTree,phaseStrip,visitStrip};
})();
