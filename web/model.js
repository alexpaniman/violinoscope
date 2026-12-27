// Recorded units, display groups and the defaults shared by the report views.
(function () {
  'use strict';
  const R = window.ExplorerRender;
  // An observed zero, a small positive measurement and a missing value
  // are three distinct states. Callers handle missing values.
  const pctLabel = v => v === 0 ? '0' : v > 0 && v < .0005 ? '<0.1' : (v*100).toFixed(v < .095 ? 1 : 0);
  const msLabel = v => v === 0 ? '0' : v > 0 && v < .01 ? '<.01' : v.toFixed(v < 1 ? 2 : v < 10 ? 1 : 0);

  // The downloaded page reuses the recorded summary. Treat its units and
  // metadata as read-only and keep all view state on the returned object.
  function load(summary) {
    const {meta, units, failures = []} = summary;
    const groups = new Map();
    units.forEach((u, i) => {
      if (!groups.has(u.g)) groups.set(u.g, []);
      groups.get(u.g).push(i);
    });
    return {meta, units, failures, columns: [], partition: [],
      groups: Array.from(groups, ([id, units]) => ({ id, units })).sort((a, b) => b.units.length - a.units.length)};
  }

  // Snap intervals outward to the recording's display grid, then merge
  // touching runs. The hovered strip and the cohort use identical coverage.
  function visitFrames(data,col,i,visit) {
    const iv=data.measuredColumns[col].iv[i];
    if (!iv.length) return;
    const total=Math.round(data.units[i].ms*1e6)/1000;
    snap(iv,total,data.meta.units || 500,visit);
  }
  // Keep the numeric loop independent of recording lookups. WebKit
  // visits millions of intervals much faster with these inputs alone.
  function snap(iv,total,grid,visit) {
    if (!(total>0)) return;
    let start=0, end=0;
    for (let j=0; j<iv.length; j+=2) {
      if (iv[j+1]<=0 || iv[j]>=total) continue;
      const a=Math.floor(Math.max(0,iv[j])*grid/total);
      const b=Math.min(grid,Math.max(a+1,Math.ceil(iv[j+1]*grid/total)));
      if (a>end) {
        if (end>start) visit(start/grid,end/grid);
        start=a;
      }
      end=Math.max(end,b);
    }
    if (end>start) visit(start/grid,end/grid);
  }

  // Mean busy fraction per bin. Charge the two partial edges and accumulate
  // fully covered bins with a prefix sum, even for long, solid intervals.
  function* occupancySteps(data, col, units) {
    const B=R.BINS, acc=new Float64Array(B), changes=new Int32Array(B);
    if (!units.length) return acc;
    function add(start,end) {
      const a=start*B, b=end*B, left=Math.floor(a), right=Math.ceil(b)-1;
      if (left===right) acc[left]+=b-a;
      else {
        acc[left]+=left+1-a;
        acc[right]+=b-right;
        if (left+1<right) { changes[left+1]++; changes[right]--; }
      }
    }
    for (let j=0;j<units.length;j++) {
      visitFrames(data,col,units[j],add);
      if ((j&2047)===2047) yield;
    }
    let whole=0;
    for (let k=0; k<B; k++) {
      whole+=changes[k];
      acc[k]=(acc[k]+whole)/units.length;
    }
    return acc;
  }

  const GAP_MIN = 10000;
  function initialTimeline(meta, units) {
    if (meta.sampled_cpu) return 'unit';
    if (meta.timeline !== 'auto') return meta.timeline || 'wall';
    const previous = new Map();
    for (const u of [...units].sort((a,b) => a.at-b.at)) {
      const last = previous.get(u.ds);
      if (last) {
        const gap = u.at-last.end, shorter = Math.min(last.ms,u.ms);
        if (gap > Math.max(GAP_MIN,5*Math.max(last.ms,u.ms))) return 'unit';
        // Ignore small timestamp overlaps at handoff. Compare only clocks from the same run.
        if (shorter>0 && -gap >= Math.max(.01,.05*shorter)) return 'unit';
      }
      const end=u.at+u.ms;
      if (!last || end>last.end) previous.set(u.ds,{end,ms:u.ms});
    }
    return 'wall';
  }

  window.ExplorerModel = { initialTimeline, GAP_MIN, load, visitFrames, occupancySteps, pctLabel, msLabel };
})();
