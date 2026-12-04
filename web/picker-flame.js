// The picker and the merged profile use the same packed rectangles and ownership strip.
(function () {
  'use strict';
  const X=window.TX, {chartTree,phaseStrip,visitStrip}=X.flameGeometry;
  const cache=new WeakMap();
  function paint(strip,x0,x1) {
    const stops=[];
    visitStrip(strip,x0,x1,(a,b,part)=>{
      const color=part===0 ? 'var(--picker-free)' : part===1 ? 'var(--picker-covered)' :
        'var(--picker-'+window.ViolinTree.phaseHues[part-2]+')';
      stops.push({color,from:100*(a-x0)/(x1-x0),to:100*(b-x0)/(x1-x0)});
    });
    if (stops.length<2) return stops[0]?.color || 'var(--picker-free)';
    return 'linear-gradient(to right,'+stops.map(s=>s.color+' '+s.from+'% '+s.to+'%').join(',')+')';
  }
  X.pickerFlame = function (roots,side,author,parent) {
    if (cache.has(roots)) return cache.get(roots);
    const nodes=[{depth:-1,kids:new Map()}];
    function append(row,caller) {
      const k=nodes.length, weight=row.weights[side], {mix,detail}=author.ownership(parent,row,side);
      const n={row,weight,detail,share:weight ? 1-(mix.get(0)||0)/weight : 0,
        depth:nodes[caller].depth+1,kids:new Map(),mix,part:0};
      nodes.push(n);
      nodes[caller].kids.set(row.route,k);
      for (const child of row.children) append(child,k);
    }
    for (const row of roots) append(row,0);
    const total=roots.reduce((sum,row)=>sum+row.weights[side],0);
    const chart=chartTree(nodes,0,k=>nodes[k].weight,1/(total||1));
    const strip=phaseStrip(chart,{nodes});
    const bars=chart.rects.map(({node,x0,x1,depth})=>({
      row:node.row,x0,x1,depth,share:node.share,detail:node.detail,paint:paint(strip,x0,x1),
    }));
    cache.set(roots,bars);
    return bars;
  };
})();
