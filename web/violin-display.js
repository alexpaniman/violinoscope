// Temporary comparison views for the live plot. They only change how
// filled datasets are drawn. Reference outlines and dots keep their roles.
(function () {
  'use strict';
  const X=window.TX, {R,S,data,n1}=X;
  if (X.meta.report?.mixedViolinsOnly) {
    X.$('violin-display')?.remove();
    X.violinDisplay={mode:'mixed',colorKey:X.sideKey,sync(){}};
    return;
  }
  const control=X.$('violin-mode'), label=X.$('violin-display');
  const choices=[
    ['mixed','Mixed','Fill, outline and dot roles from Datasets'],
    ['pooled','Pooled','One distribution of all filled observations'],
    ['split','Split','One density per side, dots colored by dataset'],
    ['layers','Half layers','Each dataset on its assigned side'],
    ['overlay','Overlay','Overlapping full densities'],
    ['outline','Outlines','Each dataset drawn as a contour'],
    ['stacked','Stacked','Density contributed by each dataset, weighted by sample count'],
    ['dots','Dots','Individual observations inside a pooled silhouette'],
    ['rain','Raincloud','Pooled density and a strip of observations per dataset'],
    ['ranges','Intervals','10th to 90th percentiles, quartiles and median'],
    ['parallel','Parallel','One narrow violin per dataset'],
    ['delta','Difference','Overlap in gray, excess density on the corresponding side']
  ];
  for (const [value,name,title] of choices) {
    const option=new Option(name,value);
    option.title=title;
    control.add(option);
  }
  let mode='mixed';
  function sync() {
    label.hidden=S.view!=='violins' || data.groups.length<2;
    if (label.hidden) return;
    control.value=mode;
    const option=control.selectedOptions[0];
    label.querySelector('span').textContent=option.text;
    control.title=option.title;
  }
  control.onchange=()=>{
    mode=control.value;
    X.forgetPrepared();
    X.render();
  };
  function colorKey(id) {
    if (S.view!=='violins' || mode==='mixed' || mode==='delta') return X.sideKey(id);
    return 'dataset:'+id;
  }

  // A uniform grid over the entire range can miss a narrow distribution
  // completely. Keep samples from each outline, including its peak and
  // zero just beyond either edge, so gaps between datasets stay empty.
  function commonGrid(curves) {
    const points=new Set(), stride=Math.ceil(curves.length/3);
    for (const {density:{grid,dens}} of curves) {
      const step=grid[1]-grid[0];
      points.add(grid[0]-step).add(grid.at(-1)).add(grid.at(-1)+step);
      for (let j=0;j<grid.length;j+=stride) points.add(grid[j]);
      points.add(grid[dens.indexOf(1)]);
    }
    return Float64Array.from(points).sort();
  }
  // Stack and difference use densities with equal integrals before
  // weighting each stacked dataset by its sample count.
  function combine(series,stack) {
    const curves=series.filter(h=>h.density);
    if (!curves.length) return null;
    const grid=commonGrid(curves), n=grid.length;
    const total=new Float64Array(n), bands=[];
    let peak=0;
    for (const h of series) {
      const g=h.density;
      const inner=stack ? total.slice() : null, outer=new Float64Array(n);
      for (let i=0;i<n;i++) {
        const u=grid[i], value=g && u>=g.grid[0] && u<=g.grid.at(-1) ? g.width(u)*g.magnitude : 0;
        outer[i]=stack ? (total[i]+=h.count*value) : value;
        peak=Math.max(peak,outer[i]);
      }
      bands.push({inner,outer});
    }
    if (!peak) return null;
    if (!stack) {
      for (let i=0;i<n;i++) total[i]=Math.min(bands[0].outer[i],bands[1].outer[i]);
      for (const b of bands) b.inner=total;
    }
    return {bands,grid,peak};
  }

  function lane(i,n,mode) {
    const start=mode==='rain' ? .06 : -1;
    const width=(1-start)/n;
    return {mid:start+(i+.5)*width, radius:width*.42};
  }
  // The actual sample IDs and ordinates are shared by drawing, inspection
  // and selection. Only the horizontal spread changes between previews.
  function scatter(h,i,n,mode,combined) {
    const {mid,radius}=lane(i,n,mode);
    const q=j=>h.q ? h.q[j] : (j+1)/(h.count+1);
    const width=j=>h.w ? h.w[j] : .8;
    const spread=j=>(2*q(j)-1)*width(j);
    const colorOf=u=>'dataset:'+data.units[u].g;
    if (mode==='delta') return {...h,opacity:.18};
    if (mode==='split') return {...h,colorOf};
    if (mode==='layers') return {...h,opacity:.5};
    if (mode==='rain') return {...h,offset:j=>mid+(2*q(j)-1)*radius};
    if (mode==='parallel') return {...h,offset:j=>mid+spread(j)*radius};
    if (mode==='ranges') return {...h,offset:j=>mid+(2*q(j)-1)*radius,opacity:.18};
    if (mode==='stacked' && combined && h.density) {
      const {bands,grid,peak}=combined, {inner,outer}=bands[i];
      const offset=j=>{
        const u=h.u[j], t=2*q(j)-1;
        let lo=0, hi=grid.length-1;
        while (hi-lo>1) {
          const mid=(lo+hi)>>1;
          if (grid[mid]<=u) lo=mid; else hi=mid;
        }
        const f=(u-grid[lo])/(grid[hi]-grid[lo]);
        const at=k=>inner[k]+Math.abs(t)*(outer[k]-inner[k]);
        return (t<0 ? -1 : 1)*((1-f)*at(lo)+f*at(hi))/peak;
      };
      return {...h,offset,opacity:.27};
    }
    if (mode==='pooled' || mode==='dots') return {...h,colorOf,offset:spread};
    return {...h,offset:spread,opacity:mode==='outline' ? .14 : .45};
  }

  function* prepareSteps(p,mode,value,scenario) {
    const {scale,view}=p;
    const separate=mode!=='split' && mode!=='delta';
    const sources=[];
    if (separate) for (const {id,units} of X.report.groups()) {
      const side=S.side[id];
      if (side!=='left' && side!=='right') continue;
      const selected=S.range ? units.filter(i=>X.unitVisible(data.units[i])) : units;
      sources.push({name:X.groupName(id),key:'dataset:'+id,side,units:selected});
    }
    const sides=['left','right'].map(key=>({key,side:key,name:X.sideNames(key),units:view[key]}));
    const pool=['pooled','dots','rain'].includes(mode);
    const all=pool && {key:'ink',name:'Pooled',units:view.units.filter(i=>['left','right'].includes(S.side[data.units[i].g]))};
    const groups=!separate ? sides : pool && mode!=='rain' ? [all] : sources;
    const cols=[];
    for (let c=0;c<p.cols.length;c++) {
      const base=p.model.cols[c], sim=p.simulated?.cols[c];
      const measure=g=>{
        const {key,side,name,units}=g, sign=side==='left' ? -1 : 1;
        const reuse=side && (side===key || units.length===view[side].length && mode!=='ranges');
        const h=reuse ? base.halves[side] : R.distribution({value,scale,intervals:mode==='ranges'},c,key,sign,units);
        const projected=reuse ? sim?.halves[side] : scenario && R.distribution({scale,value:scenario},c,key,sign,units,h);
        return {...h,key,name,projected};
      };
      const filled=groups.map(measure);
      const pooled=mode==='rain' ? measure(all) : null;
      const combined=mode==='delta' || mode==='stacked' ? combine(filled,mode==='stacked') : null;
      const series=filled.map((h,i)=>scatter(h,i,filled.length,mode,combined));
      series.push(...base.series.slice(2));
      // Leave space for the plot on reports with many datasets. The hover
      // still lists individual medians, as do the phase cards.
      const stats=filled.length>4 ? sides.map(measure) : filled;
      cols.push({series,filled,combined,pooled,stats});
      yield;
    }
    return {mode,cols,statRows:cols[0]?.stats.length || 2,stripGroups:separate ? sources : sides};
  }

  // Geometry is in fractions of the column's half width. SVG stays
  // proportional under zoom, including the offline picture export.
  function draw(chart,c) {
    const {p,xOf,half,yOfU,theme:T}=chart, {mode}=p.display;
    const {filled,pooled,combined}=p.display.cols[c], scale=p.scale;
    const x=t=>n1(xOf(c)+t*half), y=v=>n1(yOfU(scale.fwd(v)));
    let shapes='',ticks='';
    function tick(h,mid,r,color=T.ink) {
      if (!Number.isFinite(h.median)) return;
      ticks+='<path d="M'+x(mid-r)+' '+y(h.median)+'H'+x(mid+r)+'" stroke="'+color+'" stroke-width="1.7" stroke-linecap="round"/>';
    }
    function ribbon(grid,samples,a,b,color,alpha,stroke='none',dash='') {
      let d='';
      for (const j of samples) d+=(j?'L':'M')+x(a(j))+' '+n1(yOfU(grid[j]));
      for (let i=samples.length-1;i>=0;i--) {
        const j=samples[i];
        d+='L'+x(b(j))+' '+n1(yOfU(grid[j]));
      }
      shapes+='<path d="'+d+'Z" fill="'+color+'" fill-opacity="'+alpha+'" stroke="'+stroke+'" stroke-linejoin="round" stroke-width="1.2"'+
        (dash ? ' stroke-dasharray="'+dash+'"' : '')+'/>';
    }
    function density(h,mid,r,sign,color,opacity,dash='') {
      const curve=(d,projected)=>{
        if (!d || !Number.isFinite(d.median)) return;
        const g=d.density;
        if (!g) {
          if (projected) shapes+='<path d="M'+x(mid-(sign===1?0:r*.8))+' '+y(d.median)+'H'+x(mid+(sign===-1?0:r*.8))+'" stroke="'+color+'" stroke-dasharray="3 2"/>';
          return;
        }
        const samples=R.outlineSamples(g.grid,[g.dens],r*half);
        ribbon(g.grid,samples,j=>mid-(sign===1 ? 0 : r*g.dens[j]),j=>mid+(sign===-1 ? 0 : r*g.dens[j]),
          color,projected ? 0 : opacity,color,projected ? '3 3' : dash);
      };
      curve(h,false);
      curve(h.projected,true);
    }
    if (combined) {
      const {bands,grid,peak}=combined;
      const edges=[bands[0].inner,...bands.map(b=>b.outer)];
      const samples=R.outlineSamples(grid,edges,half/peak);
      if (mode==='delta') {
        const common=j=>bands[0].inner[j]/peak;
        ribbon(grid,samples,j=>-common(j),common,T.muted,.25);
      }
      bands.forEach(({inner,outer},i)=>{
        const h=filled[i];
        if (!h.density) return;
        const both=filled.every(s=>s.density);
        const color=mode==='delta' && !both ? T.muted : T[h.key];
        for (const sign of mode==='delta' ? [h.side] : [-1,1])
          ribbon(grid,samples,j=>sign*inner[j]/peak,j=>sign*outer[j]/peak,color,.75);
      });
    }
    if (pooled) {
      density(pooled,0,1,-1,T.muted,.3);
      tick(pooled,-.48,.41);
    }
    filled.forEach((h,i)=>{
      if (!h.count) return;
      const n=filled.length, color=T[h.key], {mid,radius}=lane(i,n,mode);
      if (mode==='split' || mode==='delta' || mode==='layers') {
        if (mode!=='delta') density(h,0,1,h.side,color,mode==='layers' ? .28 : .13);
        else if (h.projected) density(h.projected,0,1,h.side,color,0,'3 3');
        tick(h,h.side*.46,mode==='layers' ? .26 : .46,mode==='layers' ? color : T.ink);
      } else if (mode==='dots' || mode==='pooled') {
        if (mode==='pooled') density(h,0,1,0,T.muted,.18);
        else if (h.projected) density(h.projected,0,1,0,T.muted,0,'3 3');
        tick(h,0,.68);
      } else if (mode==='parallel' || mode==='rain' || mode==='ranges') {
        if (mode==='parallel') density(h,mid,radius,0,color,.52);
        else if (h.projected) tick(h.projected,mid,radius*.7,color);
        if (mode==='ranges' && h.interval) {
          const [p10,p25,p75,p90]=h.interval;
          const segment=(lo,hi,w)=>'<path d="M'+x(mid)+' '+y(lo)+'V'+y(hi)+'" stroke="'+color+'" stroke-width="'+n1(w)+'"/>';
          shapes+=segment(p10,p90,1.4)+segment(p25,p75,Math.max(1.7,Math.min(11,half*radius*1.35)));
        }
        tick(h,mid,radius*.85);
      } else {
        const dash=mode==='outline' ? ['','5 2','2 2','7 2 2 2'][i%4] : '';
        if (mode!=='stacked') density(h,0,1,0,color,mode==='outline' ? 0 : .2,dash);
        else if (h.projected) density(h.projected,0,1,0,color,0,'3 3');
        tick(h,mid,radius*.85,color);
      }
    });
    return {shapes,ticks};
  }
  X.violinDisplay={get mode(){return mode;},sync,colorKey,prepareSteps,draw};
})();
