// Stack the same bands on both plots. Only the right edge is involved in
// label placement, so trying a different stack never resamples a curve.
(function () {
  'use strict';
  const GAP=14, REACH=14;
  function targets(order,{visible,curves},height) {
    const rows=[];
    let y=0;
    for (let k=0;k<order.length;k++) {
      const part=order[k];
      if (!visible.has(part)) continue;
      const h=curves.get(part).at(-1)*height;
      if (part.kind==='whole') rows.push({k,y:y+h/2});
      y+=h;
    }
    return rows;
  }

  // Subtract the minimum row spacing, fit nondecreasing positions by
  // pooling adjacent inversions, then restore the spacing. This minimizes
  // squared connector lengths without crossings or clipping.
  function fit(rows,height) {
    const blocks=[];
    for (let i=0;i<rows.length;i++) {
      let sum=rows[i].y-i*GAP, n=1;
      while (blocks.length && blocks.at(-1).mean>sum/n) {
        const last=blocks.pop();
        sum+=last.sum;
        n+=last.n;
      }
      blocks.push({mean:sum/n,sum,n});
    }
    const last=height-(rows.length-.5)*GAP;
    let i=0, cost=0;
    for (const block of blocks) {
      const base=Math.max(GAP/2,Math.min(last,block.mean));
      for (let j=0;j<block.n;j++,i++) {
        const row=rows[i];
        row.ly=base+i*GAP;
        row.offset=Math.abs(row.ly-row.y);
        cost+=row.offset**2+4*Math.max(0,row.offset-REACH)**2;
      }
    }
    return cost;
  }

  // Even the best stack may end in many hairlines. Drop the least
  // prominent label in a crowded run, keeping its band and hover details.
  function callouts(order,bands,height) {
    const rows=targets(order,bands,height);
    while (rows.length) {
      fit(rows,height);
      let at=-1;
      for (let i=0;i<rows.length;i++)
        if (rows[i].offset>REACH && (at<0 || rows[i].offset>rows[at].offset)) at=i;
      if (at<0) break;
      const target=rows[at].y;
      let priority=Infinity;
      for (const [i,row] of rows.entries()) {
        if (Math.abs(row.y-target)>GAP) continue;
        const peak=Math.max(...bands.curves.get(order[row.k]));
        if (peak<priority) {priority=peak;at=i;}
      }
      rows.splice(at,1);
    }
    return rows;
  }

  // Start with contiguous colors. Try a bounded number of single-band
  // moves, charging each new color break the cost of a long connector.
  function plan(panels,height) {
    const initial=panels[0].bands.byColor;
    const cost=order=>panels.reduce((s,p)=>s+fit(targets(order,p.bands,height),height),0);
    const runs=order=>order.reduce((n,p,i)=>n+(!i || p.hue!==order[i-1].hue),0);
    const minRuns=runs(initial);
    let grouped=initial, relaxed=initial, groupedCost=cost(initial), best=groupedCost;
    const n=initial.length;
    if (n<=36) for (let pass=0;pass<3 && best>REACH**2;pass++) {
      const start=relaxed;
      for (let i=0;i<n;i++) for (let j=0;j<n;j++) {
        if (i===j) continue;
        const move=start.slice();
        move.splice(j,0,...move.splice(i,1));
        const breaks=runs(move)-minRuns, distance=cost(move);
        if (!breaks && distance<groupedCost) {grouped=move;groupedCost=distance;}
        const score=distance+breaks*REACH**2;
        if (score<best) {best=score;relaxed=move;}
      }
      if (start===relaxed) break;
    }
    if (groupedCost-best<REACH**2/2) relaxed=grouped;
    return {height,grouped,relaxed};
  }
  window.TX.rangeLayout={plan,callouts,GAP};
})();
