// The axes, bands and branch connections span the entire plot. Only
// mount the actual curves and interactive labels near the current view.
(function () {
  'use strict';
  const X=window.TX, {S,R,data,clamp,esc,n1,txt}=X;

  function columnWindow(back,front,curves,labels,cols) {
    let first=0, end=0, arrows=new Map();
    function paintTransfers() {
      for (const el of front.querySelectorAll('[data-col]')) {
        const col=cols[Number(el.dataset.col)];
        const mark=el.querySelector('.transfer-direction');
        const direction=arrows.get(col.root ? X.layout.rootKey() : col.id) || '';
        if (mark.textContent!==direction) mark.textContent=direction;
      }
    }
    function setTransfers(next) {
      if (!arrows.size && !next.size) return;
      arrows=next;
      paintTransfers();
    }
    function mount(lo,hi) {
      if (first<=lo && end>=hi) return;
      const margin=Math.max(12,Math.ceil((hi-lo)/2));
      first=Math.max(0,lo-margin);
      end=Math.min(labels.length,hi+margin);
      back.innerHTML=curves.slice(first,end).join('');
      front.innerHTML=labels.slice(first,end).join('');
      if (arrows.size) paintTransfers();
    }
    return {mount,setTransfers};
  }

  X.phaseSvg=function(under,over,chart,tree) {
    const {header,p,theme:T,V,TR,TL,MD,colW,END,xOf,half,n,yOfU,lens,labelY,depth,nodeY,pad}=chart;
    const {open,more,visKids,isParent,counts,labels,ANGLE,SIZE,COUNT,SIDE}=tree;
    // Keep both ways to start a layout reachable by keyboard without adding
    // a tab stop for every branch of a populated chart.
    const start=n===1 && !p.durations;
    const addButton=start ? ' role="button" tabindex="0"' : '';
    over.setAttribute('role',start ? 'group' : 'img');
    const AX=pad.x, vH=V.y1-V.y0, tlH=TL.y1-TL.y0, sc=p.scale;
    const bare=c=>p.cols[c].root && S.mode==='share';
    // Reserve room for clipped counts at the ends. Grid and labels use
    // the same ticks even on short displays.
    const ticks=[];
    let previous=Infinity;
    for (const tick of sc.ticks) {
      const y=yOfU(sc.fwd(tick.v));
      if ((sc.above && y<V.y0+20) || (sc.below && y>V.y1-20)) continue;
      if (previous-y<15 || (tick!==sc.ticks.at(-1) && y-yOfU(sc.fwd(sc.ticks.at(-1).v))<15)) continue;
      ticks.push(tick);
      previous=y;
    }

    // Under: bands, grid, violins.
    const u = [];
    const ends = R.subtreeEnd(p.cols);
    const bands = p.cols.map((col,c) => {
      const hue = data.columns[col.base]?.family;
      const starts = hue && hue !== data.columns[X.parentIdx[col.base]]?.family;
      const x = xOf(c)-colW/2+2, w = ((starts ? ends[c] : c)-c+1)*colW-4;
      const box = [x,V.y0-8,w,TR.y0+labelY-V.y0+8,6];
      if (starts) u.push(`<rect data-phase-band="${esc(col.id)}" x="${n1(x)}" y="${n1(box[1])}" width="${n1(w)}" height="${n1(box[3])}" rx="6" fill="${T.cols[col.base]}" fill-opacity=".075"/>`);
      return [x,box[1],colW-4,box[3],box[4]];
    });
    for (const t of ticks) {
      const y = yOfU(sc.fwd(t.v));
      if (t.v !== 0 && y >= V.y0 - 1 && y <= V.y1 + 1) u.push(`<path d="M${AX} ${n1(y)}H${n1(END)}" stroke="${T.grid}"/>`);
    }
    // A half's outline, and its area: the area closes along the middle, where the halves meet by colour alone.
    const outline = (c, h) => {
      const g = h.density;
      let d = '';
      for (const i of R.outlineSamples(g.grid,[g.dens],half)) d += `${i ? 'L' : 'M'}${n1(xOf(c) + h.side * g.dens[i] * half)} ${n1(yOfU(g.grid[i]))}`;
      return d;
    };
    const area = (c, h, path) => {
      const g = h.density;
      return `M${n1(xOf(c))} ${n1(yOfU(g.grid[0]))}${path.replace('M', 'L')}L${n1(xOf(c))} ${n1(yOfU(g.grid[g.grid.length - 1]))}Z`;
    };
    u.push(`<defs><clipPath id="vclip"><rect x="${AX}" y="${n1(V.y0 - 6)}" width="${n1(END - AX)}" height="${n1(vH + 6)}"/></clipPath></defs><g clip-path="url(#vclip)">`);
    const curves=[];
    let previewTicks='';
    for (let c = 0; c < n; c++) {
      const shapes=[];
      function curve(h, color, dashed, name, fill=false) {
        if (!h || !Number.isFinite(h.median) || bare(c)) return;
        // Constant values and small samples have no density. Draw their median tick.
        const y = n1(yOfU(sc.fwd(h.median)));
        const path = h.density ? outline(c,h) : `M${n1(xOf(c))} ${y}h${n1(h.side * half * 0.8)}`;
        if (fill && h.density) shapes.push(`<path d="${area(c,h,path)}" fill="${color}" fill-opacity="0.12"/>`);
        shapes.push(`<path d="${path}" fill="none" stroke="${color}" stroke-width="1.4" ${dashed ? 'stroke-dasharray="3 3"' : ''}><title>${esc(name)}</title></path>`);
      }
      if (p.display && !bare(c)) {
        const preview=X.violinDisplay.draw(chart,c);
        shapes.push(preview.shapes);
        previewTicks+=preview.ticks;
      } else for (const side of ['left', 'right']) {
        const measured = p.model.cols[c].halves[side], projected = p.simulated?.cols[c].halves[side];
        curve(measured,T[side],false,X.sideNames(side),true);
        curve(projected,T[side],true,'What-if · '+X.sideNames(side));
      }
      for (const series of p.outlines) {
        const color = T[X.sideKey(series.id)], name = X.groupName(series.id);
        curve(series.columns[c].measured,color,false,name);
        curve(series.columns[c].simulated,color,true,'What-if · '+name);
      }
      curves.push(shapes.join(''));
    }
    u.push('</g>');

    // Over: axis, medians, the tree and its labels.
    const o = [];
    for (const t of ticks) {
      const y = yOfU(sc.fwd(t.v));
      if (y >= V.y0 - 1 && y <= V.y1 + 1) o.push(txt(AX - 10, y, t.label, { anchor: 'end', base: 'central', fill: T.muted, tabular: true }));
    }
    function clipped(count,y,arrow,edge) {
      if (!count) return;
      const message=X.fmtInt(count)+(count===1?' value ':' values ')+edge+' this scale';
      const label=arrow+' '+X.compactInt(count);
      o.push('<g><title>'+message+'</title>'+txt(AX-10,y,label,{anchor:'end',base:'central',fill:T.muted,size:10.5})+'</g>');
    }
    clipped(sc.above,V.y0+4,'↑','above');
    clipped(sc.below,V.y1-4,'↓','below');
    // What the axis measures, along it.
    const fullTitle = S.mode==='parent' ? 'Share of parent' : S.mode==='share' ? 'Share of '+X.UNIT+' time' : 'Time per '+X.UNIT;
    const axisLabel = S.linear ? 'Linear' : S.mode==='ms' ? 'Log' : 'Square root';
    const statLabel = S.stat[0].toUpperCase()+S.stat.slice(1);
    const width = label=>Math.ceil(X.textWidth(label,11.5,600))+25;
    const scaleWidth=width(axisLabel), statWidth=width(statLabel);
    const shortTitle=S.mode==='ms' ? 'Time' : S.mode==='parent' ? 'Parent share' : 'Share';
    const axisTitle=X.textWidth(fullTitle,11.5,500)+scaleWidth+12<=vH ? fullTitle : shortTitle;
    const titleWidth=X.textWidth(axisTitle,11.5,500);
    const scaleStart=clamp((V.y0+V.y1-titleWidth-8+scaleWidth)/2,header+scaleWidth,V.y1-titleWidth-10);
    const controls=[
      {id:'v-scale',label:axisLabel,x:18,y:scaleStart,angle:-90,w:scaleWidth},
      {id:'v-stat',label:statLabel,x:AX-10-statWidth,y:MD.y0+18,angle:0,w:statWidth}
    ];
    o.push(`<g transform="translate(18 ${n1(scaleStart+8)}) rotate(-90)"><title>${esc(fullTitle)}</title>${txt(0,0,axisTitle,{anchor:'end',base:'central',fill:T.muted,weight:500})}</g>`);
    for (const c of controls) {
      o.push(`<g transform="translate(${n1(c.x)} ${n1(c.y)}) rotate(${c.angle})">`,
        `<rect x="0" y="-10" width="${c.w}" height="20" rx="5" fill="${T.raised}" stroke="${T.line}"/>`,
        txt(6,0,c.label,{base:'central',fill:T.ink,size:11.5,weight:600}),
        `<g transform="translate(${c.w-13} -5.5)" style="color:${T.muted}">${X.icon('chevron-down',11)}</g></g>`);
    }
    o.push(`<path d="M${AX} ${n1(V.y1)}H${n1(END)}" stroke="${T.line}"/>`);
    let med = '';
    if (!p.display) for (let c = 0; c < n; c++) {
      for (const hk of ['left', 'right']) {
        const h = p.model.cols[c].halves[hk];
        if (!Number.isFinite(h.median) || bare(c)) continue;
        const y = clamp(yOfU(sc.fwd(h.median)), V.y0, V.y1);
        med += `M${n1(xOf(c))} ${n1(y)}H${n1(xOf(c) + h.side * half * 0.92)}`;
      }
    }
    o.push(`<path d="${med}" stroke="${T.ink}" stroke-width="1.8" stroke-linecap="round"/>`);
    if (previewTicks) o.push('<g clip-path="url(#vclip)">'+previewTicks+'</g>');
    const details=Array(n).fill('');
    for (let c = 0; c < n; c++) {
      const rows=p.display?.cols[c].stats || p.model.cols[c].series.slice(0,2);
      rows.forEach((h,j)=>{
        if (!h.units.length) return;
        const summaries = h.summaries ??= new Map([['median',{value:h.median,count:h.count}]]);
        if (!summaries.has(S.stat)) summaries.set(S.stat, X.phaseStats.samples(p.cols[c],h.units,S.mode,S.stat));
        const {value,count} = summaries.get(S.stat);
        const label = X.phaseStats.format(value,S.mode);
        const room = colW-3, width = X.textWidth(label,11.5,500);
        const fit = width > room ? ` textLength="${n1(room)}" lengthAdjust="spacingAndGlyphs"` : '';
        details[c]+=`<g><title>${esc(h.name || X.sideNames(h.key))} · ${count} / ${h.units.length} observations · ${S.stat}</title>`+txt(xOf(c), MD.y0 + 12 + j * 14, label, { anchor: 'middle', base: 'central', fill: T[h.key], size: 11.5, weight: 500, tabular: true, extra: fit })+'</g>';
      });
    }
    function finish(deg,plusX) {
      under.innerHTML = u.join('');
      over.innerHTML = o.join('')+'<g></g>';
      const columns=columnWindow(under.lastElementChild,over.lastElementChild,curves,details,p.cols);
      return {bands,controls,ends,plusX,deg,...columns};
    }
    if (p.durations) {
      const name=X.fitText(p.cols[0].label,SIZE,500,colW-12);
      details[0]+=txt(xOf(0),TR.y0+labelY,name,{anchor:'middle',base:'central',fill:T.ink,weight:500,size:SIZE});
      return finish(0);
    }
    let lines = '';
    // The + comes after everything under the column, where what it adds usually goes.
    const plusAt = (c) => xOf(ends[c]) + colW / 2;
    // Several +s in one place: the deepest stays, and each one above it goes a step further along its own line.
    const deepest = new Map();
    more.forEach((add,c)=>{
      if (!add) return;
      const at=Math.round(plusAt(c));
      deepest.set(at,Math.max(deepest.get(at) || 0,depth[c]));
    });
    const plusX = (c) => plusAt(c) + Math.min((deepest.get(Math.round(plusAt(c))) - depth[c]) * 9, Math.max(0, colW / 2 - 12));
    p.cols.forEach((_, c) => {
      const y = nodeY(depth[c]), ch = visKids[c];
      if (ch.length) {
        const last = ch[ch.length - 1];
        // Past the last child, to the + when there is one.
        lines += `M${n1(xOf(c) + 7)} ${n1(y)}H${n1(more[c] ? plusX(c) - 6 : xOf(last) - 4)}`;
        if (!more[c]) lines += `Q${n1(xOf(last))} ${n1(y)} ${n1(xOf(last))} ${n1(y + 4)}`;
        for (const j of ch) lines += `M${n1(xOf(j))} ${n1(j === last && !more[c] ? y + 4 : y)}V${n1(nodeY(depth[j]) - (isParent[j] ? 6 : 0))}`;
      } else if (more[c]) lines += `M${n1(xOf(c) + 7)} ${n1(y)}H${n1(plusX(c) - 6)}`;
      lines += `M${n1(xOf(c))} ${n1(y + (isParent[c] ? 5 : 0))}V${n1(TR.y0 + labelY - 2)}`;
    });
    o.push(`<path d="${lines}" fill="none" stroke="${T.line}"/>`);
    const chCount=id=>X.layout.configuredChildren(id).length;
    const deg = n1(-ANGLE * 180 / Math.PI);
    p.cols.forEach((col, c) => {
      const parts=[details[c]];
      const x = xOf(c), y = nodeY(depth[c]), picked = X.picked.has(col.id);
      if (col.root) parts.push(`<circle cx="${n1(x)}" cy="${n1(y)}" r="3.5" fill="${T.muted}"/>`);
      else if (isParent[c]) {
        const tri = open[c] ? `M${n1(x - 4.5)} ${n1(y - 2.5)}L${n1(x + 4.5)} ${n1(y - 2.5)}L${n1(x)} ${n1(y + 3)}Z`
          : `M${n1(x - 2.5)} ${n1(y - 4.5)}L${n1(x + 3)} ${n1(y)}L${n1(x - 2.5)} ${n1(y + 4.5)}Z`;
        parts.push(`<g class="hit" data-open="${esc(col.id)}"><title>${open[c] ? 'Close' : 'Open'} ${esc(col.label)}</title><rect x="${n1(x - 11)}" y="${n1(y - 8)}" width="22" height="16" fill="transparent"/><path d="${tri}" fill="${open[c] ? T.muted : T.ink}"/></g>`);
      } else parts.push(`<circle cx="${n1(x)}" cy="${n1(y)}" r="2" fill="${T.line}"/>`);
      if (more[c]) {
        const px = plusX(c);
        o.push(`<g class="hit add" data-add="${esc(col.id)}"${addButton}><title>${esc(`Add spans or reveal hidden children of ${col.label}`)}</title>`
          + (start ? `<rect x="${n1(px-12)}" y="${n1(y-12)}" width="24" height="24" fill="transparent"/>` : '')
          + `<circle cx="${n1(px)}" cy="${n1(y)}" r="5.5" fill="${T.surface}" stroke="${X.layout.hiddenImpact(col.id)?T.sel:T.line}"/>`
          + `<path d="M${n1(px - 2.6)} ${n1(y)}h5.2M${n1(px)} ${n1(y - 2.6)}v5.2" stroke="${T.muted}" stroke-width="1.4" stroke-linecap="round"/></g>`);
      }
      if(chCount(col.id)>0 && open[c])parts.push(`<g class="hit branch-clear" data-clear-children="${esc(col.id)}"><title>Delete all children</title><rect x="${n1(x+9)}" y="${n1(y-7)}" width="14" height="14" fill="${T.surface}"/><path d="M${n1(x+13)} ${n1(y-3)}l6 6m0-6-6 6" stroke="${T.muted}" stroke-width="1.2"/></g>`);
      const hidden=X.layout.skippedAbove(col.id);
      if(hidden.length)parts.push(`<g class="hit" data-unhide="${esc(col.id)}" style="color:${T.muted}"><title>${hidden.length === 1 ? 'Reveal ' + esc(X.layout.label(hidden[0])) : 'Reveal hidden parents'}</title><rect x="${n1(x-9)}" y="${n1(y-26)}" width="18" height="18" rx="4" fill="${T.surface}"/><g transform="translate(${n1(x-7)} ${n1(y-24)})">${X.visibilityIcon()}</g></g>`);
      // Picked to merge, on a tint.
      parts.push(`<g class="hit" data-col="${c}" transform="translate(${n1(x + 3)} ${n1(TR.y0 + labelY)}) rotate(${deg})">`
        + `<rect x="${n1(-lens[c] - 4)}" y="-3" width="${n1(lens[c] + 8)}" height="${n1(SIZE + 6)}" rx="4" fill="${picked ? T.sel : 'transparent'}" fill-opacity="${picked ? 0.22 : 0}"${picked ? ` stroke="${T.sel}"` : ''}/>`
        + (col.merged ? `<g transform="translate(${n1(-lens[c]-17)} 1)" opacity=".7"><title>Group</title><path d="M1 1h3v3H1zM1 8h3v3H1zM9 4.5h3v3H9zM4 2.5h2v7H4M6 6h3" fill="none" stroke="${T.muted}" stroke-width="1.1"/></g>` : '')
        + `<text class="transfer-direction" x="6" y="10" fill="${T.sel}" aria-hidden="true"></text><text text-anchor="end" dominant-baseline="hanging" font-family="${X.SANS}" font-size="${SIZE}" fill="${T.ink}">${esc(labels[c])}`
        + `${counts[c] ? `<tspan dx="4" dy="${n1((SIZE - COUNT) * 0.8)}" font-size="${COUNT}" fill="${T.muted}">${counts[c]}</tspan>` : ''}</text></g>`);
      details[c]=parts.join('');
    });
    // The second tree's +: small and dashed, at the side, clear of the + at the end of the root's line.
    {
      const sx = Math.max(END + SIDE - 12, ...p.cols.map((_, c) => more[c] ? plusX(c) + 20 : xOf(c) + 20)), sy = nodeY(0);
      o.push(`<g class="hit add" data-add="${X.ROOT2}"${addButton}><title>Add a projection or drop a name here. Projections measure spans separately and leave phase totals unchanged.</title>`
        + `<rect x="${n1(sx - 10)}" y="${n1(sy - 10)}" width="20" height="20" fill="transparent"/>`
        + `<circle cx="${n1(sx)}" cy="${n1(sy)}" r="5" fill="none" stroke="${T.line}" stroke-dasharray="2 2"/>`
        + `<path d="M${n1(sx - 2.3)} ${n1(sy)}h4.6M${n1(sx)} ${n1(sy - 2.3)}v4.6" stroke="${T.muted}" stroke-width="1.2" stroke-linecap="round"/></g>`);
    }
    // Its axis as the violins' is: named along it, ticked where its grid lines are, through each compilation's time.
    o.push(`<text transform="translate(16 ${n1((TL.y0 + TL.y1) / 2)}) rotate(-90)" text-anchor="middle" dominant-baseline="central" font-family="${X.SANS}" font-size="11.5" font-weight="500" fill="${T.muted}">${tlH<68 ? 'When' : 'When it runs'}</text>`);
    [['start', 0], ['25%', 0.25], ['50%', 0.5], ['75%', 0.75], ['end', 1]].forEach(([label, v]) => {
      if (tlH<74 && (v===.25 || v===.75)) return;
      o.push(txt(AX - 10, clamp(TL.y0 + v * (TL.y1 - TL.y0), TL.y0 + 6, TL.y1 - 6), label, { anchor: 'end', base: 'central', fill: T.muted, tabular: true }));
    });

    return finish(deg,plusX);
  };
})();
