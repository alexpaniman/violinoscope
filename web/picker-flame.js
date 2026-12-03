// Display the same recorded paths as the tree picker, packed by their time on one side.
(function () {
  'use strict';
  const X=window.TX, {chartTree,phaseStrip,visitStrip}=X.flameGeometry;
  const colors=['var(--picker-free)','var(--picker-covered)'];

  function framePaint(strip,x0,x1,covered) {
    if (covered<=0 || covered>=1) return colors[Number(covered>=1)];
    const parts=[], widths=[0,0];
    visitStrip(strip,x0,x1,(a,b,part)=>{
      parts.push({part,width:b-a});
      widths[part]+=b-a;
    });
    // The profile packs overlapping children into their parent's width. Preserve
    // the measured coverage of this frame even when its children were squeezed.
    for (const part of [0,1]) if (!widths[part]) {
      parts.push({part,width:1});
      widths[part]=1;
    }
    let at=0;
    const stops=parts.map(({part,width})=>{
      const from=at;
      at+=100*width/widths[part]*(part ? covered : 1-covered);
      return colors[part]+' '+from+'% '+at+'%';
    });
    return 'linear-gradient(to right,'+stops.join(',')+')';
  }
  const cache=new WeakMap();
  X.pickerFlame = function (roots,side,author,parent) {
    if (cache.has(roots)) return cache.get(roots);
    const nodes=[{depth:-1,kids:new Map()}];
    function append(row,caller) {
      const k=nodes.length, weight=row.weights[side], share=author.coverage(parent,row,side);
      const n={row,weight,share,depth:nodes[caller].depth+1,kids:new Map(),
        mix:new Map([[0,weight*(1-share)],[1,weight*share]]),part:Number(share===1)};
      nodes.push(n);
      nodes[caller].kids.set(row.route,k);
      for (const child of row.children) append(child,k);
    }
    for (const row of roots) append(row,0);
    const total=roots.reduce((sum,row)=>sum+row.weights[side],0);
    const chart=chartTree(nodes,0,k=>nodes[k].weight,1/(total||1));
    const strip=phaseStrip(chart,{nodes});
    const bars=chart.rects.map(({node,x0,x1,depth})=>({
      row:node.row,x0,x1,depth,share:node.share,paint:framePaint(strip,x0,x1,node.share),
    }));
    cache.set(roots,bars);
    return bars;
  };
})();
