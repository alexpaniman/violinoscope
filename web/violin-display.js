// A display changes only the presentation. Every comparison uses the
// assigned Left and Right cohorts, regardless of the visible shapes.
(function () {
  'use strict';
  const X=window.TX, {R,S,data,n1,esc}=X;
  const choices=data.groups.length<2 || X.meta.report?.mixedViolinsOnly ? [] : [
    ['split','Split','Left and Right share a violin'],
    ['pooled','Pooled','One density for both sides, with dots colored by side'],
    ['ranges','Intervals','Median, quartiles and the 10th to 90th percentiles'],
    ['parallel','Parallel','One violin for each side'],
    ['rain','Raincloud','Density beside individual observations']
  ];
  let mode=choices.find(([id])=>id===X.meta.violinMode)?.[0] ?? 'split';
  function select(value) {
    if (value===mode || !choices.some(([key])=>key===value)) return;
    mode=value;
    X.render();
  }

  // Positions are fractions of a column's half width. Dot placement, curve
  // painting and the occupancy strips share the same boundaries.
  function plan(mode,groups,view) {
    const sides=groups.filter(g=>g.role!=='extra'), extra=groups.length-sides.length;
    const pooled=mode==='pooled' && sides.length===2;
    if (pooled) {
      const units=extra ? view.profile.units : view.units;
      groups=[{key:'muted',name:'Pooled',units,colorOf:i=>S.side[data.units[i].g]},...groups.slice(2)];
    }
    const split=mode==='split' && sides.length>0;
    const lanes=split ? 1+extra : groups.length;
    const series=groups.map((group,i)=>{
      const part=split && group.role!=='extra';
      const lane=part ? 0 : split ? i-sides.length+1 : i;
      const mid=(2*lane+1)/lanes-1, radius=(lanes>1 ? .9 : 1)/lanes;
      const sign=part ? group.role==='left' ? -1 : 1 : 0;
      return {...group,mid,radius,sign};
    });
    const strips=[];
    for (const {key,units,mid,sign} of series) {
      const left=mid-(sign===1 ? 0 : 1/lanes), right=mid+(sign===-1 ? 0 : 1/lanes);
      if (pooled && key==='muted') strips.push({...sides[0],left,right:mid},{...sides[1],left:mid,right});
      else strips.push({key,units,left,right});
    }
    return {mode,series,lanes,pooled,strips,dividers:lanes>1 || !!extra};
  }

  function draw(chart,c) {
    const {p,xOf,half,yOfU,theme:T,V}=chart, {mode,series}=p.display;
    const x=t=>n1(xOf(c)+t*half), y=v=>n1(yOfU(p.scale.fwd(v)));
    const shapes=[],ticks=[];
    for (let i=0;i<series.length;i++) {
      const {mid,radius:r,sign,key,name}=series[i], color=T[key];
      const h=p.model.cols[c].series[i], projected=p.simulated?.cols[c].series[i];
      const direction=mode==='rain' ? -1 : sign;
      const a=direction===1 ? 0 : -r, b=direction===-1 ? 0 : r;
      function tick(row,dashed) {
        const yy=X.clamp(y(row.median),V.y0,V.y1);
        const stroke=dashed ? color : T.ink;
        ticks.push(`<path d="M${x(mid+a*.92)} ${yy}H${x(mid+b*.92)}" stroke="${stroke}" stroke-width="1.8" stroke-linecap="round"${dashed ? ' stroke-dasharray="3 3"' : ''}/>`);
      }
      function curve(row,dashed) {
        if (!row || !Number.isFinite(row.median)) return;
        const g=row.density;
        if (mode==='ranges') {
          if (dashed) {tick(row,true);return;}
          const [p10,p25,p75,p90]=row.interval;
          const segment=(lo,hi,w)=>`<path d="M${x(mid)} ${y(lo)}V${y(hi)}" stroke="${color}" stroke-width="${n1(w)}"/>`;
          shapes.push(segment(p10,p90,1.4),segment(p25,p75,Math.min(11,half*r*1.35)));
          return;
        }
        // Only stroke the outside. The two halves meet without a seam.
        let path,area;
        if (g) {
          const samples=R.outlineSamples(g.grid,g.dens,r*half);
          const edge=(width,j)=>x(mid+width*g.dens[j])+' '+n1(yOfU(g.grid[j]));
          const front=samples.map(j=>edge(a || b,j)).join('L');
          if (direction) {
            path='M'+front;
            area='M'+edge(0,0)+'L'+front+'L'+edge(0,g.grid.length-1)+'Z';
          } else {
            path=area='M'+front+'L'+samples.reverse().map(j=>edge(b,j)).join('L')+'Z';
          }
        } else path=`M${x(mid+a*.8)} ${y(row.median)}H${x(mid+b*.8)}`;
        if (area && !dashed) shapes.push(`<path d="${area}" fill="${color}" fill-opacity=".12"/>`);
        shapes.push(`<path d="${path}" fill="none" stroke="${color}" stroke-width="1.4" stroke-linejoin="round"${dashed ? ' stroke-dasharray="3 3"' : ''}><title>${dashed?'What-if · ':''}${esc(name)}</title></path>`);
      }
      curve(h,false);
      curve(projected,true);
      if (Number.isFinite(h.median)) tick(h,false);
    }
    return {shapes:shapes.join(''),ticks:ticks.join('')};
  }
  X.violinDisplay={get mode(){return mode;},choices,select,plan,draw};
})();
