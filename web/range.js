// Duration filter, histogram and breakdown. Only a committed range
// changes other views. Pointer movement previews a local draft.
(function () {
  'use strict';
  const X = window.TX, S = X.S, data = X.data;
  const { $, esc, clamp, n1 } = X;
  let commit;
  let RC = null, drag = null;
  let separate=true;
  function rangeDomain() {
    const key=JSON.stringify(S.side);
    if (!RC || RC.key!==key) RC={key,...X.rangeData.distribution()};
    const split=separate && RC.groups.length===2;
    if (split!==RC.split) {
      RC.pending=null;
      RC.split=split;
      RC.limit=null;
      RC.ranking=null;
      RC.order=null;
      RC.panels=split ? RC.groups.map(group=>({groups:[group]})) : [{groups:RC.groups}];
    }
    return RC;
  }

  // The filter's chip says what the range is; the card with the histogram opens under it.
  function renderChip() {
    const r = S.range;
    const {units,totalMs}=X.unitsInView(true);
    $('range-chip').title=X.nUnits(units.length)+' · '+X.fmtTotal(totalMs)+' total '+X.UNIT+' time';
    const labels = r?.map(X.round3);
    const bounds = labels && labels[0]===labels[1] ? r : labels;
    $('range-value').textContent = r ? bounds.join('–')+' ms' : '';
    $('range-value').hidden = !r;
    $('range-chip').classList.toggle('on', !!r);
  }
  function placeCard() {
    const card = $('rangecard'), chip = $('range-chip').getBoundingClientRect(), stage = $('stage').getBoundingClientRect();
    card.style.left = `${clamp(chip.right - stage.left - card.offsetWidth, 8, Math.max(8, stage.width - card.offsetWidth - 8))}px`;
    const top=clamp(chip.bottom-stage.top+6,8,Math.max(8,stage.height-300));
    card.style.top=top+'px';
    card.style.maxHeight=(stage.height-top-8)+'px';
  }
  function toggleRange(open) {
    $('rangecard').hidden = !open;
    $('range-chip').setAttribute('aria-expanded', String(open));
    if (open) { placeCard(); renderCard(); placeCard(); }
    else {
      if (RC) {RC.pending=null;RC.error=null;}
      drag=null;
      $('card-cross').hidden=true;
      X.hideTip();
    }
  }

  const cardSize={width:null, extraHeight:0};
  // Filtering needs only the histogram. Compute the explanatory bands in
  // batches and keep the handles live even on a cold, high-cardinality view.
  function* bands(rc,limit) {
    yield* X.rangeData.breakdownSteps(rc,limit);
    rc.limit=limit;
  }
  async function resume(rc,steps,first) {
    const cancelled=()=>RC!==rc || rc.pending!==steps;
    try { await X.tasks.prepare(steps,cancelled,first); }
    catch (error) { if (!cancelled()) rc.error=error; }
    if (cancelled()) return;
    rc.pending=null;
    renderCard();
  }
  function prepare(rc,limit) {
    if (rc.pending || rc.error || rc.limit===limit) return;
    const steps=bands(rc,limit);
    try {
      const first=X.tasks.batch(steps);
      if (!first.done) {
        rc.pending=steps;
        resume(rc,steps,first);
      }
    } catch (error) { rc.error=error; }
  }
  // Use the same frequency scale and bin boundaries on every panel.
  // Narrow views combine adjacent bins rather than drawing hairline bars.
  function histogram(rc,layout) {
    const {w,xOfL,HIST,END}=layout, T=X.T;
    const groups=rc.groups, stride=w<220 ? 4 : w<470 || !rc.split && groups.length>1 ? 2 : 1;
    rc.stride=stride;
    const nb=rc.NB/stride, width=w/nb;
    const summarize=(counts,size)=>{
      const values=new Float64Array(nb);
      for (let b=0;b<rc.NB;b++) values[Math.floor(b/stride)]+=counts[b]/size;
      return values;
    };
    const series=new Map();
    for (const group of [...groups,...rc.refs]) {
      const row={measured:summarize(group.counts,group.units.length)};
      if (group.side && X.proj()) {
        if (!group.projected) {
          const counts=group.projected=new Uint32Array(rc.NB);
          for (const i of group.units) counts[rc.bin(rc.log(X.totalMs(i,false)))]++;
        }
        row.projected=summarize(group.projected,group.units.length);
      }
      series.set(group,row);
    }
    let peak=0;
    for (const g of series.keys()) {
      const row=series.get(g);
      peak=Math.max(peak,...row.measured,...(row.projected || []));
    }
    peak ||= 1;
    const height=v=>v ? Math.max(1.25,Math.min(v/peak,1)*(HIST-7)) : 0;
    const x=b=>layout.PAD+b*width;
    function outline(y,values,color,proj) {
      let d='M'+n1(x(0))+' '+n1(y);
      values.forEach((v,b)=>{d+='V'+n1(y-height(v))+'H'+n1(x(b+1));});
      return `<path d="${d}V${n1(y)}" fill="none" stroke="${color}" stroke-width="1.25" stroke-linejoin="round"${proj?' stroke-dasharray="3 2"':''}/>`;
    }
    return (out,panel)=>{
      const y=panel.y+HIST-2, count=panel.groups.length;
      const gap=clamp(width*.18,1,3), bw=(width-gap)/Math.max(count,1);
      const side=panel.groups[0]?.side;
      const refs=rc.refs;
      out.push(`<path d="M${x(0)} ${n1(y)}H${END}" stroke="${T.line}"/>`);
      panel.groups.forEach((g,i)=>{
        const row=series.get(g), color=T[g.side];
        let path='';
        row.measured.forEach((v,b)=>{
          if (!v) return;
          const h=height(v), at=x(b)+gap/2+i*bw;
          path+=`M${n1(at)} ${n1(y)}v-${n1(h)}h${n1(Math.max(1,bw-(count-1)*.6))}v${n1(h)}Z`;
        });
        out.push(`<path class="range-bars" data-side="${g.side}" d="${path}" fill="${color}" opacity=".79"/>`);
        if (row.projected) out.push(outline(y,row.projected,count===1 ? T.m3 : color,true));
      });
      const legend=panel.groups.concat(refs);
      const slots=Math.max(2,Math.floor((HIST-4)/16));
      const rows=Math.min(legend.length,slots);
      for (let i=0;i<rows;i++) {
        const ly=panel.y+HIST/2+(i-(rows-1)/2)*16;
        if (i===slots-1 && legend.length>slots) {
          out.push(X.txt(END+27,ly,'+'+(legend.length-i)+' more',{base:'central',fill:T.muted,size:11}));
          break;
        }
        const g=legend[i], color=T[g.side || X.sideKey(g.g)];
        const label=g.side ? X.sideNames(g.side) : X.groupName(g.g), n=g.units.length.toLocaleString();
        const available=layout.W-END-32, room=available-8-X.textWidth(n,11,400);
        const name=room<60 ? (g.side ? X.sideNames(g.side,X.report.shortName) : X.report.shortName(g.g)) : label;
        const showCount=room>=60 || X.textWidth(name,11.5,600)<=room;
        out.push(`<g class="range-series"><title>${esc(label)} · ${esc(X.nUnits(g.units.length))}</title>`);
        if (g.side) out.push(`<rect x="${END+14}" y="${n1(ly-4)}" width="8" height="8" rx="2" fill="${color}"/>`);
        else out.push(`<g transform="translate(${END+12} ${n1(ly-6)})">${X.glyph(S.side[g.g],color)}</g>`);
        out.push(X.txt(END+27,ly,X.fitText(name,11.5,600,showCount ? room : available),{base:'central',fill:T.ink,size:11.5,weight:600}));
        if (showCount) out.push(X.txt(layout.W-3,ly,n,{base:'central',anchor:'end',fill:T.muted,size:11,tabular:true}));
        out.push('</g>');
      }
      // Extras share the horizontal clock but never supply phase time.
      for (const g of refs) out.push(outline(y,series.get(g).measured,T[X.sideKey(g.g)],false));
      if (S.sel!==null && (!rc.split || S.side[data.units[S.sel].g]===side || refs.some(g=>g.g===data.units[S.sel].g))) {
        const px=n1(xOfL(rc.log(data.units[S.sel].ms)));
        out.push(`<path d="M${px} ${panel.y}V${n1(y)}" stroke="${T.sel}" stroke-width="2"/>`);
      }
    };
  }

  function ticks(rc,xOfL,w,y) {
    const out=[], span=rc.hi-rc.lo;
    const density=Math.min(9,Math.max(1,w/56/span));
    let edge=-Infinity;
    function tick(l,label) {
      if (l<rc.lo || l>rc.hi) return;
      const x=xOfL(l), half=X.textWidth(label,10.5,400)/2;
      const center=Math.max(half,x);
      if (center-half<edge+6) return;
      out.push(`<path d="M${n1(x)} ${n1(y-12)}v3" stroke="${X.T.line}"/>`);
      out.push(X.txt(center,y,label,{anchor:'middle',fill:X.T.muted,size:10.5,tabular:true}));
      edge=center+half;
    }
    if (rc.zero) tick(rc.stop,'0');
    // Keep decade ticks on wide domains. A short cluster of similar
    // measurements may sit entirely between two decades.
    if (span<.6 && !rc.zero) {
      const [a,b]=rc.bounds, target=(b-a)/Math.max(2,Math.floor(w/62));
      const unit=10**Math.floor(Math.log10(target));
      const step=unit*[1,2,5,10].find(v=>v*unit>=target);
      for (let i=Math.ceil(a/step);i*step<b;i++) tick(rc.log(i*step),X.fmtMs(i*step));
    } else {
      const multiples=density>=7 ? [1,2,3,4,5,6,7,8,9] : density>=3 ? [1,2,5] : [1];
      for (let e=Math.floor(rc.lo);e<=rc.hi;e++) for (const m of multiples) {
        const l=e+Math.log10(m);
        if (!rc.zero || l>rc.stop) tick(l,X.decade(m*10**e));
      }
    }
    return out.join('');
  }

  // Part of the chart SVG so the key is identical in an exported picture.
  function phaseLegend(rc,width) {
    const families=new Map(), out=[];
    const parts=rc.panels[0].bands?.byColor || [];
    for (const p of parts) {
      if (!p.hue || !rc.panels.some(panel=>panel.bands.visible.has(p))) continue;
      if (!families.has(p.hue)) families.set(p.hue,new Set());
      families.get(p.hue).add(rc.panels[0].source.breakdown.labels[p.family]);
    }
    let x=7, y=14;
    for (const [hue,names] of families) {
      const name=Array.from(names).join(' · ');
      const label=X.fitText(name,11,500,Math.min(width-32,232));
      const w=X.textWidth(label,11,500)+14;
      if (x>7 && x+w>width-7) {x=7;y+=18;}
      out.push(`<g transform="translate(${n1(x)} ${y})"><title>${esc(name)}</title>`,
        `<rect y="-4" width="9" height="9" rx="2" fill="${X.T.phasePalette[hue]}"/>`,
        X.txt(14,0,label,{base:'central',fill:X.T.ink,size:11,weight:500}),'</g>');
      x+=w+18;
    }
    return {height:out.length ? y+9 : 0, svg:out.join('')};
  }

  function renderCard() {
    const rc=rangeDomain(), card=$('rangecard'), svg=$('range-svg'), T=X.T;
    const picture=$('range-picture');
    if (!X.layout.ready) { picture.disabled=true;svg.innerHTML='';return; }
    $('range-mode').hidden=rc.groups.length!==2;
    for (const b of $('range-mode').children)
      b.setAttribute('aria-pressed',(b.dataset.plots==='split')===rc.split);
    const colors=$('range-colors');
    const onlyTimes=rc.groups.length ? X.layout.pathCount===1 : rc.refs.length>0;
    const W=svg.clientWidth || card.clientWidth-24, PAD=7;
    const labels=clamp(W*.36,105,310), w=Math.max(1,W-2*PAD-labels), END=PAD+w;
    const xOfL=l=>PAD+(l-rc.lo)/(rc.hi-rc.lo)*w;
    const GAP=rc.split ? 13 : 0, N=rc.panels.length;
    const room=innerHeight-svg.getBoundingClientRect().top-50-GAP;
    const natural=(rc.split ? 130 : 185)+Math.max(0,W-400)*.13;
    const minHist=Math.max(43,Math.min(5,rc.panels[0].groups.length+rc.refs.length)*16+5);
    const HIST=onlyTimes ? clamp(natural+cardSize.extraHeight/N,64,Math.max(64,room/N-5)) : minHist;
    // Reserve room for the key without coupling the partition budget to
    // how many names happened to fit on the previous render.
    const DOMH=onlyTimes ? 0 : clamp(natural+cardSize.extraHeight/N,74,Math.max(74,(room-42)/N-HIST-5));
    const limit=clamp(Math.floor(Math.min(DOMH/X.rangeLayout.GAP,W/34)),2,28);
    const empty=!rc.groups.length, waiting=X.scenarioOn() && !X.proj();
    const reorder=rc.DOMH!==DOMH || rc.groupColors!==colors.checked;
    rc.DOMH=DOMH;
    rc.groupColors=colors.checked;
    if (!onlyTimes && !empty && !waiting) {
      if (reorder && rc.limit===limit) X.rangeData.orderBands(rc,colors.checked);
      prepare(rc,limit);
    }
    colors.parentElement.hidden=!!rc.pending || rc.order?.grouped===rc.order?.relaxed;
    picture.disabled=waiting || !!rc.pending || !!rc.error;
    svg.setAttribute('aria-busy',String(waiting || !!rc.pending));
    const legend=phaseLegend(rc,W);
    const out=[], H=HIST+5+DOMH, bottom=H*N+GAP, Ht=bottom+19+legend.height;
    const drawHistogram=histogram(rc,{W,w,xOfL,PAD,END,HIST});
    for (const [i,panel] of rc.panels.entries()) {
      panel.y=i*(H+GAP);
      panel.top=panel.y+HIST+5;
      out.push(`<g class="range-plot" data-panel="${i}">`);
      drawHistogram(out,panel);
      if (DOMH && panel.dom) {
        out.push(...dominanceSvg(panel.dom,xOfL,panel.top,DOMH,W,i));
      } else if (DOMH) {
        const status=empty ? 'Choose a dataset for the left or right.' :
          rc.error ? 'Breakdown failed. Reopen to retry.' : 'Calculating breakdown…';
        out.push(X.txt(W/2,panel.top+DOMH/2,status,{anchor:'middle',fill:T.muted,size:12}));
      }
      out.push('</g>');
    }
    out.push(ticks(rc,xOfL,w,bottom+15));
    if (legend.svg) out.push(`<g class="phase-legend" transform="translate(0 ${n1(bottom+19)})">${legend.svg}</g>`);
    for (let i=0;i<2;i++) {
      out.push(`<rect class="range-mask" height="${n1(bottom)}" fill="${T.surface}" fill-opacity=".68"/>`);
      out.push(`<g class="range-handle"><path d="M0 1V${HIST}" stroke="${T.ink}" stroke-width="1.25"/>`);
      out.push(`<rect x="-4" y="${HIST/2-9}" width="8" height="18" rx="3" fill="${T.surface}" stroke="${T.ink}" stroke-width="1.25"/></g>`);
    }
    svg.setAttribute('viewBox',`0 0 ${W} ${Ht}`);
    svg.setAttribute('height',Ht);
    svg.innerHTML=out.join('');
    Object.assign(rc,{W,PAD,w,xOfL,bottom,HIST});
    updateHandles(rc);
  }

  // A drag previews just two masks and two grips. No interpolation,
  // rebinning or SVG parsing on the pointer-move path.
  function updateHandles(rc) {
    const r=drag ? drag.range : S.range, svg=$('range-svg');
    rc.xa=rc.xOfL(r?.[0] ? clamp(rc.log(r[0]),rc.lo,rc.hi) : rc.lo);
    rc.xb=rc.xOfL(r ? clamp(rc.log(r[1]),rc.lo,rc.hi) : rc.hi);
    const masks=svg.querySelectorAll('.range-mask'), grips=svg.querySelectorAll('.range-handle');
    masks[0].setAttribute('width',n1(rc.xa-rc.PAD));
    masks[0].setAttribute('x',rc.PAD);
    masks[1].setAttribute('x',n1(rc.xb));
    masks[1].setAttribute('width',n1(Math.max(0,rc.PAD+rc.w-rc.xb)));
    grips[0].setAttribute('transform','translate('+n1(rc.xa)+' 0)');
    grips[1].setAttribute('transform','translate('+n1(rc.xb)+' 0)');
    const shown=r || rc.bounds;
    if (document.activeElement!==$('range-lo')) $('range-lo').value=String(r && !drag ? shown[0] : X.round3(shown[0]));
    if (document.activeElement!==$('range-hi')) $('range-hi').value=String(r && !drag ? shown[1] : X.round3(shown[1]));
    $('range-all').disabled=!r;
  }

  // The share of each part of compile time, stacked, against compile time, across the whole range: smooth bands with a
  // hairline of the card between them, each named once, at the right. Where a bucket has few compilations, or none,
  // the bands are lightly veiled.
  function dominanceSvg(dom,xOfL,y0,h,W,id) {
    const out=[], T=X.T, G=dom.grid.length, cum=dom.cum;
    const parts=dom.parts.map(({hue,label,kind,visible,shade})=>{
      const stroke=T.phasePalette[hue] || X.mix(T.unowned,T.ink,.36);
      const fade=kind==='remainder' ? (hue ? .42 : .67) : [.07,.32,.19][shade%3];
      return {label,hue,visible,stroke,fill:X.mix(stroke,T.surface,fade)};
    });
    const visible=parts.map((_,k)=>k).filter(k=>parts[k].visible);
    if (!visible.length) return out;
    const yOf = (v) => y0 + v * h, xa = xOfL(dom.grid[0]), xb = xOfL(dom.grid[G - 1]);
    out.push(`<defs><clipPath id="dom-clip-${id}"><rect x="${n1(xa)}" y="${n1(y0)}" width="${n1(xb - xa)}" height="${n1(h)}" rx="6"/></clipPath></defs><g clip-path="url(#dom-clip-${id})">`);
    for (const k of visible) {
      let top = '', bottom = '';
      for (let j = 0; j < G; j++) top += `${top ? 'L' : 'M'}${n1(xOfL(dom.grid[j]))} ${n1(yOf(cum[j][k]))}`;
      for (let j = G - 1; j >= 0; j--) bottom += `L${n1(xOfL(dom.grid[j]))} ${n1(yOf(cum[j][k + 1]))}`;
      out.push(`<path class="band" data-k="${k}" data-hue="${parts[k].hue || ''}" d="${top}${bottom}Z" fill="${parts[k].fill}" stroke="${T.surface}" stroke-width="1.2" stroke-linejoin="round"/>`);
    }
    // Few compilations: veiled.
    for (let j = 0; j < G;) {
      if (!dom.wide[j]) { j++; continue; }
      const a = j;
      while (j<G && dom.wide[j]===dom.wide[a] && !!dom.support[j]===!!dom.support[a]) j++;
      // From halfway to the grid point before to halfway to the one after.
      const mid = (q) => (xOfL(dom.grid[clamp(q, 0, G - 1)]) + xOfL(dom.grid[clamp(q + 1, 0, G - 1)])) / 2;
      const x0 = mid(a - 1), x1 = mid(j - 1);
      const shade=dom.wide[a]===2 ? .78 : dom.support[a] ? .13 : j-a>G/20 ? .66 : .36;
      out.push(`<rect class="sparse" x="${n1(x0)}" y="${n1(y0)}" width="${n1(Math.max(1, x1 - x0))}" height="${n1(h)}" fill="${T.surface}" fill-opacity="${shade}"/>`);
    }
    out.push('</g>');
    const {GAP}=X.rangeLayout;
    for (const row of dom.callouts) {
      const k=row.k, y=y0+row.y, ly=y0+row.ly;
      out.push(`<path class="band-leader" d="M${n1(xb+1)} ${n1(y)}C${n1(xb+9)} ${n1(y)} ${n1(xb+13)} ${n1(ly)} ${n1(xb+21)} ${n1(ly)}" fill="none" stroke="${parts[k].stroke}" stroke-width="1.2"/>`);
      // The swatch and its label form one continuous hover target.
      let name=parts[k].label;
      if (dom.callouts.some(r=>r.k!==k && parts[r.k].label===name)) {
        const parent=dom.parts[k].path.at(-2);
        if (parent) name=parent+' › '+name;
      }
      const label=X.fitText(name,11,400,W-xb-39);
      out.push(`<g class="band-label" data-k="${k}" transform="translate(${n1(xb+23)} ${n1(ly)})">`);
      out.push(`<rect x="0" y="-${GAP/2}" width="${n1(16+X.textWidth(label,11,400))}" height="${GAP}" fill="transparent"/>`);
      out.push(`<rect y="-4" width="8" height="8" rx="2" fill="${parts[k].fill}"/>`);
      out.push(X.txt(12,0,label,{base:'central',fill:T.ink,size:11}),'</g>');
    }
    return out;
  }

  // The part under the pointer in the stack: lift it, fade the rest.
  function hoverBand(k) {
    const svg = $('range-svg');
    svg.classList.toggle('hl', k >= 0);
    svg.querySelectorAll('path.band.on').forEach((p) => p.classList.remove('on'));
    svg.querySelectorAll('.band-label.on').forEach((p) => p.classList.remove('on'));
    if (k >= 0) {
      svg.querySelectorAll(`[data-k="${k}"]`).forEach(p=>p.classList.add('on'));
    }
  }

  function cardPointer(e) {
    const rc = RC, svg = $('range-svg');
    if (!rc || rc.w === undefined) return null;
    const b = svg.getBoundingClientRect();
    const x = (e.clientX - b.left) * rc.W / b.width, y = (e.clientY - b.top) * rc.W / b.width;
    return { x, y, l: rc.lo + clamp((x - rc.PAD) / rc.w, 0, 1) * (rc.hi - rc.lo), px: e.clientX - b.left };
  }

  function partExplanation(dom, k, j, limit) {
    const part = dom.parts[k], support = dom.support[j];
    const near = support ? `${X.nUnits(support.n)}, ${X.fmtMs(support.lo)}–${X.fmtMs(support.hi)}${support.edge ? ' · nearest average' : ''}`
      : 'No units here · interpolated between neighbouring averages';
    // Retain the largest contributions only. Equal values keep tree order.
    const details=[];
    let count=0, sum=0;
    for (const item of part.details) {
      const value=dom.sourceMean.valueAt(item,j);
      if (!(value>1e-8)) continue;
      count++;
      sum+=value;
      if (details.length===limit && details[limit-1].value>=value) continue;
      let at=details.length;
      while (at && details[at-1].value<value) at--;
      const own=typeof item==='number', node=own ? item : item[0];
      const label=dom.breakdown.labels[node]+(own && dom.breakdown.branches.first[node] ? ': own time' : '');
      details.splice(at,0,{label,value});
      if (details.length>limit) details.pop();
    }
    const explanation=part.other ? 'Time outside the named bands.'
      : part.kind==='remainder' ? 'Contributions within this phase.' : 'Recorded steps and own time.';
    const rows = details.map((d) => `<div class="part-detail"><span>${esc(d.label)}</span><b>${esc(X.fmtPct(d.value))}</b></div>`);
    if (count > limit) rows.push(`<div class="part-detail k"><span>${count - limit} smaller contributions</span><b>${esc(X.fmtPct(Math.max(0, sum-details.reduce((a, d) => a + d.value, 0))))}</b></div>`);
    return `<div class="t1">${esc(part.label)} · ${esc(X.fmtPct(dom.mean[j][k]))} of ${esc(X.UNIT)} time</div>`
      + `<div class="k">At ${esc(X.fmtMs(dom.value(dom.grid[j])))}${X.proj() ? ', if the what-if held' : ''}</div>`
      + `<div class="k">${esc(near)}</div>`
      + (part.path.length > 1 ? `<div class="part-path k">${esc(part.path.join(' › '))}</div>` : '')
      + `<div class="part-explanation">${esc(explanation)} Percentages are of ${esc(X.UNIT)} time.</div>${rows.join('')}`;
  }

  function hover(rc,at,e) {
    const svg=$('range-svg'), cross=$('card-cross'), outer=$('rangecard');
    const label=e.target.closest('.band-label');
    const inside=at.x>=rc.PAD && at.x<=rc.PAD+rc.w;
    const panel=rc.panels.find(p=>at.y>=p.y && at.y<=p.top+rc.DOMH);
    const stage=$('stage').getBoundingClientRect();
    const tip=html=>X.tipHtml(html,e.clientX-stage.left,e.clientY-stage.top);
    cross.hidden=true;
    if (panel && inside && at.y<=panel.y+rc.HIST) {
      hoverBand(-1);
      const b=rc.bin(at.l), first=b-b%rc.stride;
      const atBin=i=>rc.value(rc.lo+(rc.hi-rc.lo)*i/rc.NB);
      const rows=[...rc.groups,...rc.refs].map(g=>{
        const n=g.counts.slice(first,first+rc.stride).reduce((a,v)=>a+v,0);
        const name=g.side ? X.sideNames(g.side) : X.groupName(g.g);
        return `<div class="part-detail"><span>${esc(name)}</span><b>${n.toLocaleString()} · ${esc(X.fmtPct(n/g.units.length))}</b></div>`;
      });
      return tip(`<div class="t1">${X.fmtMs(atBin(first))}–${X.fmtMs(atBin(first+rc.stride))}</div>`+rows.join(''));
    }
    const dom=panel?.dom;
    if (!dom?.parts.length || (!inside && !label) || at.y<panel.top) {
      hoverBand(-1);
      return X.hideTip();
    }
    if (inside) {
      const b=svg.getBoundingClientRect(), c=outer.getBoundingClientRect();
      cross.hidden=false;
      cross.style.transform=`translateX(${Math.round(b.left-c.left+at.px)}px)`;
      cross.style.top=`${b.top-c.top+outer.scrollTop+panel.top*b.width/rc.W}px`;
      cross.style.height=`${rc.DOMH*b.width/rc.W}px`;
    }
    const j=clamp(Math.round((at.l-rc.lo)/(rc.hi-rc.lo)*(dom.grid.length-1)),0,dom.grid.length-1);
    const cum=dom.cum[j], v=(at.y-panel.top)/rc.DOMH;
    let k=0;
    while (k<dom.parts.length-1 && cum[k+1]<=v) k++;
    if (label) k=Number(label.dataset.k);
    hoverBand(k);
    const heading=rc.split ? `<div class="k">${esc(X.sideNames(panel.groups[0].side))}</div>` : '';
    tip(heading+partExplanation(dom,k,j,8));
  }

  function wireCard() {
    function redraw() {
      X.hideTip();
      $('card-cross').hidden=true;
      hoverBand(-1);
      renderCard();
    }
    $('range-colors').onchange=redraw;
    $('range-mode').onclick=e=>{
      const button=e.target.closest('[data-plots]');
      if (!button) return;
      separate=button.dataset.plots==='split';
      redraw();
    };
    const grip=$('range-resize'),card=$('rangecard');
    let sizing=null, frame=0;
    function resize(width,extra) {
      const stage=$('stage');
      cardSize.width=clamp(width,Math.min(300,stage.clientWidth-16),stage.clientWidth-16);
      cardSize.extraHeight=clamp(extra,-300,innerHeight);
      card.style.width=cardSize.width+'px';
      if (!frame) frame=requestAnimationFrame(()=>{frame=0;placeCard();renderCard();});
    }
    grip.onpointerdown=e=>{
      if(e.button!==0)return;
      sizing={x:e.clientX,y:e.clientY,w:card.offsetWidth,h:cardSize.extraHeight};
      grip.setPointerCapture(e.pointerId);e.preventDefault();
    };
    grip.onpointermove=e=>{if(sizing)resize(sizing.w+sizing.x-e.clientX,sizing.h+e.clientY-sizing.y);};
    grip.onpointerup=grip.onpointercancel=grip.onlostpointercapture=()=>{sizing=null;};
    function reset() {
      cardSize.width=null;
      cardSize.extraHeight=0;
      card.style.removeProperty('width');
      placeCard();
      renderCard();
    }
    grip.ondblclick=reset;
    grip.onkeydown=e=>{
      if (e.key==='Home') { e.preventDefault(); reset(); return; }
      const step={ArrowLeft:[40,0],ArrowRight:[-40,0],ArrowDown:[0,28],ArrowUp:[0,-28]}[e.key];
      if(step){e.preventDefault();resize(card.offsetWidth+step[0],cardSize.extraHeight+step[1]);}
    };
    const svg = $('range-svg'), cross = $('card-cross');
    svg.addEventListener('pointerdown', (e) => {
      if (!e.isPrimary || e.button!==0) return;
      const at = cardPointer(e);
      if (!at || at.y>RC.bottom+19) return;
      const r=S.range || RC.bounds;
      const left=Math.abs(at.x-RC.xa), right=Math.abs(at.x-RC.xb), near=Math.min(left,right)<=9;
      if (!near && (at.x<RC.PAD || at.x>RC.PAD+RC.w)) return;
      // When both handles coincide, anchor the exact selected duration.
      // The direction of motion chooses which end to extend.
      const which=near && r[0]!==r[1] ? (left<right ? 'a' : 'b') : 'new';
      drag={which,start:near ? r[0] : RC.value(at.l),moved:false,range:r.slice(),id:e.pointerId};
      svg.setPointerCapture(e.pointerId);
      X.hideTip();
      cross.hidden = true;
    });
    svg.addEventListener('pointermove', (e) => {
      if (drag && drag.id!==e.pointerId) return;
      // The stage's violin hover handler clears its tooltip; do that before showing this card's explanation.
      if (S.view === 'violins') X.violins.leave(e);
      e.stopPropagation();
      const at = cardPointer(e);
      if (!at) return;
      svg.style.cursor = at.y<=RC.bottom+19 && at.x >= RC.PAD && at.x <= RC.PAD + RC.w ? 'ew-resize' : 'default';
      if (!drag) return hover(RC,at,e);
      drag.moved = true;
      const v=RC.value(at.l);
      if (drag.which === 'a') drag.range[0] = Math.min(v, drag.range[1]);
      else if (drag.which === 'b') drag.range[1] = Math.max(v, drag.range[0]);
      else drag.range = [Math.min(drag.start,v),Math.max(drag.start,v)];
      updateHandles(RC);
    });
    svg.addEventListener('pointerup', (e) => {
      if (drag?.id!==e.pointerId) return;
      const d = drag;
      drag = null;
      if (d.moved) setRange(d.range);
      else renderCard();
    });
    svg.onpointercancel=svg.onlostpointercapture=e=>{
      if (drag?.id===e.pointerId) {drag=null;renderCard();}
    };
    svg.addEventListener('pointerleave', () => { cross.hidden = true; hoverBand(-1); if (!drag) X.hideTip(); });
    svg.addEventListener('dblclick', e => { const at=cardPointer(e); if(at && at.y<=RC.bottom+19 && at.x>=RC.PAD && at.x<=RC.PAD+RC.w)setRange(null); });
    for (const [id, k] of [['range-lo', 0], ['range-hi', 1]]) {
      $(id).addEventListener('change', () => {
        const text = $(id).value.trim().replace(',', '.');
        const v = Number(text);
        if (!text || !Number.isFinite(v) || v < 0) {
          $(id).value = String(S.range?.[k] ?? X.round3(RC.bounds[k]));
          return;
        }
        const r=(S.range || RC.bounds).slice();
        r[k] = v;
        setRange(r[0] <= r[1] ? r : [r[1], r[0]]);
      });
      $(id).addEventListener('keydown', (e) => { if (e.key === 'Enter') $(id).blur(); });
    }
    $('range-chip').addEventListener('click', () => toggleRange($('rangecard').hidden));
    $('range-all').addEventListener('click', () => setRange(null));
  }

  function setRange(r) {
    if (r && RC && r[0]<=RC.bounds[0]*1.0001 && r[1]>=RC.bounds[1]*.9999) r=null;
    commit(r);
  }
  X.setRange = setRange;

  X.range = {
    get preparing() { return !!RC?.pending || !!RC && X.scenarioOn() && !X.proj(); },
    init(update) { commit=update; wireCard(); },
    renderChip,
    render() {
      if ($('rangecard').hidden) return;
      placeCard();
      renderCard();
    },
    close() { toggleRange(false); },
    invalidate() { RC=null; },
  };
})();
