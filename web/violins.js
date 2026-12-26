// The violins view layers the SVG distributions, point cloud, SVG labels and
// time strips below a separate hover canvas. Pan and zoom reuse the raster
// while the viewport is covered, then repaint at the settled scale.
// What-if: each part's factor in a pill at the top of its column, and the factors in a row when it is clicked.
// The tree under the violins is what X.layout shows: a triangle opens or closes a column, a + at the end of a
// column's children adds the ones not shown, Shift and a click on names picks violins to merge, a name dragged onto
// another column merges the two, and a double-click on a name renames it.
(function () {
  'use strict';
  const X = window.TX, S = X.S, R = X.R, data = X.data;
  const { $, esc, clamp, n1, txt } = X;
  const HALF = R.HALF, RIGHT = 20, AX = 96, MIN_COL = 48, MAX_COL = 68, ANGLE = 30 * Math.PI / 180, SIZE = 12.5, DOT = 2.8, DIAMOND = 10;
  const DOT_R = DOT / 2;  // as the GPU draws it
  const COUNT = 10.5;  // the size of a merged violin's count of spans

  const MAX_ZOOM = 12, GAP = 0.6, SIDE = 52;

  let root, pill, pills, menu, under, over, heat, hover, pad, points;
  let G = null, lastKey = null, pendingDots = null;
  let dismissedStart=false;
  function finishDots() {
    if (!pendingDots) return;
    X.tasks.finish(pendingDots);
    pendingDots = null;
  }
  async function paintDots(job,first) {
    if (pendingDots!==job) return;
    await X.tasks.prepare(job,()=>pendingDots!==job,first);
    if (pendingDots!==job) return;
    pendingDots=null;
    drawHover();
  }
  // The zoom: a layer point p shows at (x, y) + z·p. Marks grow only as its square root, so zooming in pulls crowded
  // dots apart, and lines keep their width.
  const Z = { z: 1, x: 0, y: 0 };
  const mark = () => 1 / Math.sqrt(Z.z);
  let contentWidth=0, contentHeight=0, dotView, heatView;
  function view(W,H) {
    const v=X.layerView(root,Math.max(W,contentWidth),Math.max(H,contentHeight),Z);
    // Keep an identical device-pixel grid across pans. The canvas transform
    // compensates for this offset, including at a fractional zoom.
    v.x=Math.round(v.x*v.s)/v.s;
    v.y=Math.round(v.y*v.s)/v.s;
    v.mark=mark();
    return v;
  }
  const toLayer = (px, py) => [(px - Z.x) / Z.z, (py - Z.y) / Z.z];

  function init() {
    root = $('violins'); pill = $('v-whatif'); pills = $('v-factors'); menu = $('v-factor-menu');
    // The box takes any factor from 0 to 100, typed as 0.3, ×0.3 or x0.3, on Enter; the arrows step as − and + do.
    menu.addEventListener('keydown', (e) => {
      if (e.target.tagName !== 'INPUT') return;
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { stepFactor(e.key === 'ArrowUp' ? 1 : -1); e.preventDefault(); return; }
      if (e.key !== 'Enter') return;
      const v = Number(e.target.value.trim().replace(/^[x×*]\s*/i, '').replace(',', '.'));
      if (e.target.value.trim() !== '' && Number.isFinite(v) && v >= 0 && v <= 100) {
        const id=menuId;
        closeMenu(); X.setFactor(id,v);
        pills.querySelector('[data-pill="'+G.p.cols.findIndex(col=>col.id===id)+'"]')?.focus();
      }
      else { e.target.classList.add('bad'); e.target.select(); setTimeout(() => e.target.classList.remove('bad'), 700); }
      e.preventDefault();
    });
    under = $('v-under'); over = $('v-over'); heat = $('v-heat'); hover = $('v-hover'); pad = $('hitpad');
    // The what-if pill waits for the pointer to move to where the violins are now.
    X.on('layout', () => { pendingDots=null; pill.hidden = true; dismissedStart=false; });
    X.on('suggestion', label=>{
      const button=$('v-start-main');
      if (button.onclick===X.layouts.suggest) button.textContent=label;
    });
    $('v-start-close').onclick=()=>{
      dismissedStart=true;
      $('v-start').hidden=true;
      root.removeAttribute('data-guide');
      $('v-scale').focus({preventScroll:true});
    };
    X.on('scenario', () => { pill.hidden = true; });
    $('v-scroll').addEventListener('scroll',scrollLayers);
    $('v-scroll-y').addEventListener('scroll',scrollLayers);
    points = X.Points($('v-dots'));
  }

  // ---------------------------------------------------------------------------------------------------------
  // Layout and drawing.

  // A fresh layout otherwise has just the root and two small + controls.
  // Keep the user's choice of layout explicit, including after Clear.
  function startActions(cols, plot, header, width, height) {
    const section=$('v-start');
    const units=X.allInView(), empty=cols.length===1, filtered=!units.length;
    let elsewhere=false;
    section.hidden=dismissedStart || (!empty && !filtered && cols.some(col=>{
      if (col.root) return false;
      // An observed zero is a match even when a ratio has no denominator.
      const observed=X.layout.availability(col.id);
      if (!observed.includes(1)) return false;
      elsewhere=true;
      return units.some(i=>observed[i]);
    }));
    // Keep the guidance inside the empty plot, clear of the median row and
    // branch controls. On a small screen let the user reveal the whole chart.
    const alone=width<=560 || plot.y1-plot.y0<190;
    root.toggleAttribute('data-guide',alone && !section.hidden);
    if (section.hidden) return;
    section.toggleAttribute('data-missing',!empty);
    if (alone) {Z.z=1; Z.x=Z.y=0;}
    const main=$('v-start-main'), more=$('v-start-more');
    function show(title,description,label,run,alternative,other) {
      $('v-start-heading').textContent=title;
      section.querySelector('p').textContent=description;
      main.textContent=label;
      main.onclick=run;
      more.hidden=!alternative;
      more.textContent=alternative || '';
      more.onclick=other || null;
    }
    const add=button=>X.edit.openAdd(X.ROOT,button.getBoundingClientRect());
    const setup=()=>X.go('setup');
    const datasets=()=>$('comparison-presets').click();
    if (filtered) {
      const range=!!S.range;
      show('No spans in view',range ? 'Try a wider duration range or choose another dataset.' : 'Choose a dataset to show its recorded spans.',
        range ? 'Clear range' : 'Choose datasets',()=>$(range ? 'range-clear' : 'comparison-presets').click());
    } else if (X.layout.pathCount===1) {
      const open='Open '+X.timeViewTitle;
      if (Object.keys(X.alignment.spec).length) show('No child paths remain','Review the path rules in Setup. '+X.recordingHint,
        'Review in Setup',setup,open,()=>X.go('timeline','chart'));
      else show('No child spans','These recordings contain only the root span. See its duration in '+X.timeViewTitle+'.',
        open,()=>X.go('timeline','chart'));
    } else if (elsewhere) {
      show('No matching phases in view','These phases were recorded in other runs. Change which runs are shown.',
        'Choose datasets',datasets,S.range && 'Clear range',()=>$('range-clear').click());
    } else if (!empty) {
      show('No matching phases','The visible phases in this layout have no matching spans. Create a new layout from this recording or match span names in Setup.',
        X.layouts.suggestLabel(),X.layouts.suggest,'Review in Setup',setup);
    } else if (X.layout.second || X.layout.configuredChildren(X.ROOT).length) {
      show('All phases are hidden','Reveal phases in the picker or choose another saved layout.',
        'Show hidden phases',()=>X.edit.openAdd(X.layout.configuredChildren(X.ROOT).length ? X.ROOT : X.ROOT2,main.getBoundingClientRect(),'hidden'),
        'Layouts',()=>$('layouts').click());
    } else if (!X.layout.hasMainChildren) {
      show('Measure separate work','These spans run on separate tracks. Add a projection to measure them alongside the main span.',
        'Choose projections',()=>X.edit.openAdd(X.ROOT2,main.getBoundingClientRect()),
        'Open '+X.timeViewTitle,()=>X.go('timeline','chart'));
    } else {
      show('Add your first violin','Each violin shows how much time a phase took across recorded calls. Start with the busiest phases or pick spans from the call tree.',
        X.layouts.suggestLabel(),X.layouts.suggest,'Choose spans',()=>add(more));
    }
    const available=Math.max(0,height-header-12);
    section.style.maxHeight=available+'px';
    section.style.top=(alone ? header+(height-header)*.5 : (plot.y0+plot.y1)*.5)+'px';
  }

  function render(opts) {
    if (X.viewLoader.busy) {
      if (!root.inert) placePills();
      else if (pendingDots) {pendingDots=null;lastKey=null;}
      return;
    }
    const W = root.clientWidth, H = root.clientHeight, T = X.T;
    if (!W || !H) return;
    const header=X.contentTop(), TOP=header+(H-header<490 ? FACTOR_SPACE : 43);
    if (!X.layout.ready) { loading(W, H, TOP); return; }
    const p = X.prepare(S.mode, S.linear);
    const key = `${p.key}|${S.stat}|${W}x${H}|${T.scheme}|${TOP}|${[...X.picked].join(',')}`;
    if (key === lastKey && !(opts && opts.force)) { drawHover(); return; }
    if (G && (G.W!==W || G.H!==H)) readScroll();
    const glide=G && G.layoutVersion===X.layout.version && (G.p.mode!==p.mode || G.linear!==S.linear) &&
      !matchMedia('(prefers-reduced-motion: reduce)').matches && G.p.vk===p.vk &&
      G.p.cols.length===p.cols.length && G.p.cols.every((c,i)=>c.id===p.cols[i].id) &&
      R.sameSamples(G.p.model,p.model);
    lastKey = key;

    // Columns keep their width until there are more than fit, so opening one moves only the columns after it and no
    // violin changes shape; the plot ends after the last column.
    // The second tree after a gap, without a root of its own; after it, a small + at the side that adds to it.
    const n = p.cols.length, two = p.cols.findIndex((col) => col.second), gap = two >= 0 ? GAP : 0;
    const colW = clamp((W - AX - RIGHT - SIDE) / Math.max(n + gap, 16), MIN_COL, MAX_COL), END = AX + (n + gap) * colW;
    contentWidth = Math.max(W, END + SIDE + RIGHT);
    const xOf = (c) => AX + (c + 0.5 + (two >= 0 && c >= two ? gap : 0)) * colW;
    // The unit's own span is the root the columns branch from; in Share it is 100% everywhere, so it shows only its
    // median time.
    const depth = p.cols.map((col) => (col.root ? 0 : X.depthIdx[col.base] + 1));
    const isParent = p.cols.map(col=>X.layout.expandable(col.id));
    const bare = (c) => p.cols[c].root && S.mode === 'share';
    const visKids = p.cols.map(() => []);
    const position = new Map(p.cols.map((col,i) => [col.id,i]));
    p.cols.forEach((col,i) => visKids[position.get(col.parent)]?.push(i));
    // An open column with anything under it off screen has a + at the end of what it shows.
    // Open with none of them shown too: its + is how to add just the ones wanted.
    const open = p.cols.map((col, c) => visKids[c].length > 0 || X.layout.open(col.id));
    const more = p.cols.map((col, c) => open[c] && isParent[c] && X.layout.addable(col.id));
    // A merged violin's name is followed by how many spans it merges, small and muted.
    const counts = p.cols.map((col) => (col.merged ? String(X.layout.size(col.id)) : ''));
    const countW = counts.map((t) => (t ? X.textWidth(t, COUNT, 400) + 4 : 0));
    const maxD = Math.max(0, ...depth);

    // Slanted labels all start on one line below the tree, so neighbours never cross; above it, room for the hide and
    // delete controls, clear of the last row of triangles. A deeper tree packs its levels closer and takes more room, so
    // the names below it keep theirs.
    const compact=H-TOP<440;
    const ROW = maxD>3 || compact ? 12 : 15, NODE0=8, labelY=NODE0+maxD*ROW+(compact ? 36 : 48);
    const cap=compact ? labelY+48 : Math.max(labelY+64,clamp(H*.19,90,180)+Math.max(0,maxD-2)*ROW);
    const labels = p.cols.map((col, c) => X.fitText(col.label, SIZE, 400, (cap - labelY - 8) / Math.sin(ANGLE) - countW[c]));
    const lens = labels.map((s, c) => X.textWidth(s, SIZE, 400) + countW[c]);
    const treeH = labelY + Math.max(...lens) * Math.sin(ANGLE) + SIZE * Math.cos(ANGLE) + 8;

    const MED=32, HEAD=compact ? 10 : 18, BOTTOM=14;
    const rest=Math.max(152,H-TOP-MED-treeH-HEAD-BOTTOM);
    const tlH=clamp(rest*.25,compact ? 44 : 64,180), vH=rest-tlH;
    contentHeight=Math.max(H,TOP+rest+MED+treeH+HEAD+BOTTOM);
    const V = { y0: TOP, y1: TOP + vH }, MD = { y0: V.y1, y1: V.y1 + MED };
    startActions(p.cols,V,header,W,H);
    clampZoom(W,H,header);
    const TR = { y0: MD.y1, y1: MD.y1 + treeH }, TL = { y0: TR.y1 + HEAD, y1: TR.y1 + HEAD + tlH };
    const sc = p.scale, yOfU = (u) => V.y1 - (u - sc.lo) / (sc.hi - sc.lo) * (V.y1 - V.y0);
    const nodeY = (d) => TR.y0 + NODE0 + d * ROW;
    const half = HALF * colW;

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
      for (const i of R.outlineSamples(g,half)) d += `${i ? 'L' : 'M'}${n1(xOf(c) + h.side * g.dens[i] * half)} ${n1(yOfU(g.grid[i]))}`;
      return d;
    };
    const area = (c, h, path) => {
      const g = h.density;
      return `M${n1(xOf(c))} ${n1(yOfU(g.grid[0]))}${path.replace('M', 'L')}L${n1(xOf(c))} ${n1(yOfU(g.grid[g.grid.length - 1]))}Z`;
    };
    u.push(`<defs><clipPath id="vclip"><rect x="${AX}" y="${n1(V.y0 - 6)}" width="${n1(END - AX)}" height="${n1(vH + 6)}"/></clipPath></defs><g clip-path="url(#vclip)">`);
    for (let c = 0; c < n; c++) {
      function curve(h, color, dashed, name, fill=false) {
        if (!h || !Number.isFinite(h.median) || bare(c)) return;
        // Constant values and small samples have no density. Draw their median tick.
        const y = n1(yOfU(sc.fwd(h.median)));
        const path = h.density ? outline(c,h) : `M${n1(xOf(c))} ${y}h${n1(h.side * half * 0.8)}`;
        if (fill && h.density) u.push(`<path d="${area(c,h,path)}" fill="${color}" fill-opacity="0.12"/>`);
        u.push(`<path d="${path}" fill="none" stroke="${color}" stroke-width="1.4" ${dashed ? 'stroke-dasharray="3 3"' : ''}><title>${esc(name)}</title></path>`);
      }
      for (const side of ['left', 'right']) {
        const measured = p.model.cols[c].halves[side], projected = p.simulated?.cols[c].halves[side];
        curve(measured,T[side],false,X.sideNames(side),true);
        if (projected && projected.v.some((v,i) => !Object.is(v,measured.v[i])))
          curve(projected,T[side],true,'What-if · '+X.sideNames(side));
      }
      for (const series of p.outlines) {
        const color = T[X.sideKey(series.id)], name = X.groupName(series.id);
        curve(series.columns[c].measured,color,false,name);
        curve(series.columns[c].simulated,color,true,'What-if · '+name);
      }
    }
    u.push('</g>');

    let placed=false;
    function* drawDots() {
      const changed=yield* X.prepareStrips(p);
      if (changed && placed) drawHeat();
      const rgb={left:X.rgb(T.left),right:X.rgb(T.right)};
      for (const id of p.view.markers.keys()) rgb[X.sideKey(id)]=X.rgb(T[X.sideKey(id)]);
      const {pos,rgba,size,pts,runs}=yield* R.dotSteps(p.model,{
        half,dot:DOT,diamond:DIAMOND,bare,xOf,yOfU,bottom:V.y1,scale:sc,rgb,
      });
      dotView=view(W,H);
      points.resize(W,H,dotView,false);
      const paint=points.set(pos,rgba,size,G.pad,glide,runs,true);
      if (paint) yield* paint;
      // Only a fully painted cloud may participate in hit testing.
      G.pts=pts;
      $('v-dots').hidden=false;
    }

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
    const width = label=>Math.ceil(X.textWidth(label,11.5,500))+18;
    const scaleWidth=Math.ceil(X.textWidth(axisLabel,11.5,600))+25, statWidth=width(statLabel);
    const shortTitle=S.mode==='ms' ? 'Time' : S.mode==='parent' ? 'Parent share' : 'Share';
    const axisTitle=X.textWidth(fullTitle,11.5,500)+scaleWidth+12<=V.y1-header ? fullTitle : shortTitle;
    const titleWidth=X.textWidth(axisTitle,11.5,500);
    const scaleStart=Math.max(header+scaleWidth,(V.y0+V.y1-titleWidth-8+scaleWidth)/2);
    const controls=[
      {id:'v-scale',label:axisLabel,x:18,y:scaleStart,angle:-90,w:scaleWidth},
      {id:'v-stat',label:statLabel,x:AX-10-statWidth,y:MD.y0+18,angle:0,w:statWidth}
    ];
    o.push(`<g transform="translate(18 ${n1(scaleStart+8)}) rotate(-90)"><title>${esc(fullTitle)}</title>${txt(0,0,axisTitle,{anchor:'end',base:'central',fill:T.muted,weight:500})}</g>`);
    for (const c of controls) {
      const scale=c.id==='v-scale';
      o.push(`<g transform="translate(${n1(c.x)} ${n1(c.y)}) rotate(${c.angle})">`,
        scale ? '<rect x="0" y="-10" width="'+c.w+'" height="20" rx="5" fill="'+T.raised+'" stroke="'+T.line+'"/>' : '',
        txt(scale?6:3,0,c.label,{base:'central',fill:scale?T.ink:T.muted,size:11.5,weight:scale?600:500}),
        `<g transform="translate(${c.w-13} -5.5)" style="color:${T.muted}">${X.icon('chevron-down',11)}</g></g>`);
    }
    o.push(`<path d="M${AX} ${n1(V.y1)}H${n1(END)}" stroke="${T.line}"/>`);
    let med = '';
    for (let c = 0; c < n; c++) {
      for (const hk of ['left', 'right']) {
        const h = p.model.cols[c].halves[hk];
        if (!Number.isFinite(h.median) || bare(c)) continue;
        const y = clamp(yOfU(sc.fwd(h.median)), V.y0, V.y1);
        med += `M${n1(xOf(c))} ${n1(y)}H${n1(xOf(c) + h.side * half * 0.92)}`;
      }
    }
    o.push(`<path d="${med}" stroke="${T.ink}" stroke-width="1.8" stroke-linecap="round"/>`);
    for (let c = 0; c < n; c++) {
      ['left', 'right'].forEach((hk, j) => {
        const h = p.model.cols[c].halves[hk];
        if (!h.units.length && !(S.mode==='parent' && p.view[hk].length)) return;
        const summaries = h.summaries ??= new Map([['median',{value:h.median,count:h.count}]]);
        if (!summaries.has(S.stat)) summaries.set(S.stat, X.phaseStats.samples(p.cols[c],h.units,S.mode,S.stat));
        const {value,count} = summaries.get(S.stat);
        const label = X.phaseStats.format(value,S.mode);
        const room = colW-3, width = X.textWidth(label,11.5,500);
        const fit = width > room ? ` textLength="${n1(room)}" lengthAdjust="spacingAndGlyphs"` : '';
        o.push(`<g><title>${count} / ${h.units.length} observations · ${S.stat}</title>`+txt(xOf(c), MD.y0 + 12 + j * 14, label, { anchor: 'middle', base: 'central', fill: T[hk], size: 11.5, weight: 500, tabular: true, extra: fit })+'</g>');
      });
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
      const x = xOf(c), y = nodeY(depth[c]), picked = X.picked.has(col.id);
      if (col.root) o.push(`<circle cx="${n1(x)}" cy="${n1(y)}" r="3.5" fill="${T.muted}"/>`);
      else if (isParent[c]) {
        const tri = open[c] ? `M${n1(x - 4.5)} ${n1(y - 2.5)}L${n1(x + 4.5)} ${n1(y - 2.5)}L${n1(x)} ${n1(y + 3)}Z`
          : `M${n1(x - 2.5)} ${n1(y - 4.5)}L${n1(x + 3)} ${n1(y)}L${n1(x - 2.5)} ${n1(y + 4.5)}Z`;
        o.push(`<g class="hit" data-open="${esc(col.id)}"><title>${open[c] ? 'Close' : 'Open'} ${esc(col.label)}</title><rect x="${n1(x - 11)}" y="${n1(y - 8)}" width="22" height="16" fill="transparent"/><path d="${tri}" fill="${open[c] ? T.muted : T.ink}"/></g>`);
      } else o.push(`<circle cx="${n1(x)}" cy="${n1(y)}" r="2" fill="${T.line}"/>`);
      if (more[c]) {
        const px = plusX(c);
        o.push(`<g class="hit add" data-add="${esc(col.id)}"><title>${esc(`Add spans or reveal hidden children of ${col.label}`)}</title>`
          + `<circle cx="${n1(px)}" cy="${n1(y)}" r="5.5" fill="${T.surface}" stroke="${X.layout.hiddenImpact(col.id)?T.sel:T.line}"/>`
          + `<path d="M${n1(px - 2.6)} ${n1(y)}h5.2M${n1(px)} ${n1(y - 2.6)}v5.2" stroke="${T.muted}" stroke-width="1.4" stroke-linecap="round"/></g>`);
      }
      if(chCount(col.id)>0 && open[c])o.push(`<g class="hit branch-clear" data-clear-children="${esc(col.id)}"><title>Delete all children</title><rect x="${n1(x+9)}" y="${n1(y-7)}" width="14" height="14" fill="${T.surface}"/><path d="M${n1(x+13)} ${n1(y-3)}l6 6m0-6-6 6" stroke="${T.muted}" stroke-width="1.2"/></g>`);
      const hidden=X.layout.skippedAbove(col.id);
      if(hidden.length)o.push(`<g class="hit" data-unhide="${esc(col.id)}" style="color:${T.muted}"><title>${hidden.length === 1 ? 'Reveal ' + esc(X.layout.label(hidden[0])) : 'Reveal hidden parents'}</title><rect x="${n1(x-9)}" y="${n1(y-26)}" width="18" height="18" rx="4" fill="${T.surface}"/><g transform="translate(${n1(x-7)} ${n1(y-24)})">${X.visibilityIcon()}</g></g>`);
      // Picked to merge, on a tint.
      o.push(`<g class="hit" data-col="${c}" transform="translate(${n1(x + 3)} ${n1(TR.y0 + labelY)}) rotate(${deg})">`
        + `<rect x="${n1(-lens[c] - 4)}" y="-3" width="${n1(lens[c] + 8)}" height="${n1(SIZE + 6)}" rx="4" fill="${picked ? T.sel : 'transparent'}" fill-opacity="${picked ? 0.22 : 0}"${picked ? ` stroke="${T.sel}"` : ''}/>`
        + (col.merged ? `<g transform="translate(${n1(-lens[c]-17)} 1)" opacity=".7"><title>Group</title><path d="M1 1h3v3H1zM1 8h3v3H1zM9 4.5h3v3H9zM4 2.5h2v7H4M6 6h3" fill="none" stroke="${T.muted}" stroke-width="1.1"/></g>` : '')
        + `<text class="transfer-direction" x="6" y="10" fill="${T.sel}" aria-hidden="true"></text><text text-anchor="end" dominant-baseline="hanging" font-family="${X.SANS}" font-size="${SIZE}" fill="${T.ink}">${esc(labels[c])}`
        + `${counts[c] ? `<tspan dx="4" dy="${n1((SIZE - COUNT) * 0.8)}" font-size="${COUNT}" fill="${T.muted}">${counts[c]}</tspan>` : ''}</text></g>`);
    });
    // The second tree's +: small and dashed, at the side, clear of the + at the end of the root's line.
    {
      const sx = Math.max(END + SIDE - 12, ...p.cols.map((_, c) => more[c] ? plusX(c) + 20 : xOf(c) + 20)), sy = nodeY(0);
      o.push(`<g class="hit add" data-add="${X.ROOT2}"><title>Add a projection or drop a name here. Projections measure spans separately and leave phase totals unchanged.</title>`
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

    under.innerHTML = u.join('');
    over.innerHTML = o.join('');
    // Statistics, selection and what-if strokes can change while every
    // measured point stays fixed. Reuse pixels and hit targets together.
    // Column identity already includes samples, units, scale and measure.
    const reuse=G && !pendingDots && G.pts.length===n && G.theme===T &&
      G.W===W && G.H===H && G.V.y0===V.y0 && G.V.y1===V.y1 &&
      G.layoutVersion===X.layout.version && p.model.cols.every((col,c)=>col===G.p.model.cols[c]);
    const deferDots=G && (pendingDots || G.layoutVersion!==X.layout.version || G.p.vk!==p.vk);
    G = { W, H, header, theme:T, linear:S.linear, bands, controls, n, two, colW, xOf, ends, nodeY, depth, plusX, layoutVersion: X.layout.version, V, TR, TL, MD, yOfU, p, pts:reuse ? G.pts : [], half, labelY, lens, END, deg, pad: { x: AX, y: V.y0 - 6, w: END - AX, h: vH + 12 } };
    if (!reuse) {
      const job=pendingDots=drawDots();
      if (deferDots) {
        $('v-dots').hidden = true;
        requestAnimationFrame(() => requestAnimationFrame(() => paintDots(job)));
      } else {
        const first=X.tasks.batch(job);
        if (first.done) pendingDots=null;
        else {
          $('v-dots').hidden=true;
          paintDots(job,first);
        }
      }
    }
    placeLayers();
    placed=true;
    drawHeat();
    drawHover();
  }

  // Until every span is read, how far that has got.
  function loading(W, H, top) {
    const T = X.T, [k, n] = X.layout.progress();
    under.innerHTML = '';
    over.removeAttribute('viewBox');
    const y = Math.max(top + 100, H * 0.4), width = 120;
    over.innerHTML = txt(W / 2, y, 'Preparing traces', { anchor: 'middle', base: 'central', fill: T.muted, size: 12 })
      + `<rect x="${(W-width)/2}" y="${y+20}" width="${width}" height="2" rx="1" fill="${T.muted}" opacity=".18"/>`
      + `<rect x="${(W-width)/2}" y="${y+20}" width="${width*k/Math.max(1,n)}" height="2" rx="1" fill="${T.muted}" opacity=".7"/>`;
    for (const c of [heat, hover]) X.chartContext(c).clearRect(0, 0, c.width, c.height);
    G = null;
    lastKey = null;
  }

  // The old look: per column, how many compilations are in the part at each moment, darker for more.
  function drawHeat() {
    const { W, H, n, xOf, half, TL, p, END, colW } = G, T = X.T;
    const ctx = X.chartContext(heat);
    // The whole compilation runs from start to end: no strip of its own.
    const from = p.cols[0] && p.cols[0].root ? xOf(0) + colW / 2 : AX;
    heatView=view(W,H);
    ctx.setTransform(...X.toView(X.fitCanvas(heat,W,H,heatView)));
    ctx.clearRect(0,0,contentWidth,contentHeight);
    const h = TL.y1 - TL.y0, B = R.BINS;
    ctx.strokeStyle = T.grid;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (const v of [0.25, 0.5, 0.75]) { ctx.moveTo(from, Math.round(TL.y0 + v * h) + 0.5); ctx.lineTo(END, Math.round(TL.y0 + v * h) + 0.5); }
    ctx.stroke();
    for (let c = 0; c < n; c++) {
      if (p.cols[c].root) continue;
      const occ = p.strips[c].values;
      for (const [hk, x0] of [['left', xOf(c) - half], ['right', xOf(c)]]) {
        const o = occ && occ[hk];
        if (!o) continue;
        ctx.fillStyle = T[hk];
        for (let b = 0; b < B; b++) {
          if (o[b] <= 0) continue;
          ctx.globalAlpha = Math.pow(Math.min(1, o[b]), 0.6) * 0.95;
          ctx.fillRect(x0, TL.y0 + b / B * h, half, h / B + 0.4);
        }
      }
      ctx.globalAlpha = 1;
      ctx.strokeStyle = T.grid;
      ctx.strokeRect(Math.round(xOf(c) - half) + 0.5, Math.round(TL.y0) + 0.5, Math.round(2 * half), Math.round(h));
    }
  }

  // Hover, selection and the open part's column.
  function drawHover() {
    if (!G || S.view!=='violins' || G.layoutVersion!==X.layout.version) return;
    const { W, H } = G, T = X.T;
    // On the CPU: on a GPU canvas a frame that only clears was sometimes dropped, leaving the last hover on screen.
    const ctx = X.chartContext(hover);
    ctx.setTransform(...X.toView(X.fitCanvas(hover, W, H, view(W, H))));
    ctx.clearRect(0,0,contentWidth,contentHeight);
    const tint = (c, a) => {
      ctx.globalAlpha = a;
      ctx.fillStyle = T.ink;
      ctx.beginPath();
      ctx.roundRect(...G.bands[c]);
      ctx.fill();
      ctx.globalAlpha = 1;
    };
    if (S.card) { const c = G.p.cols.findIndex((col) => col.id === S.card); if (c >= 0) tint(c, 0.06); }
    if (lift && lift.moved) {
      for (const c of lift.columns) tint(c, 0.05);
      if (lift.to !== null && lift.to >= 0) tint(lift.to, 0.14);
      if (lift.insert) {
        const { x, y, parent } = lift.insert;
        ctx.strokeStyle = T.sel; ctx.lineWidth = 1.5;
        ctx.beginPath();ctx.moveTo(x, G.V.y0 - 8);ctx.lineTo(x, G.TR.y0 + G.labelY - 2);
        const pi = G.p.cols.findIndex(col => col.id === parent || (col.root && parent === X.layout.rootKey()));
        if (pi >= 0) {ctx.moveTo(G.xOf(pi) + 7, y);ctx.lineTo(x, y);}
        ctx.moveTo(x - 5, y);ctx.lineTo(x + 5, y);ctx.stroke();
      }
    }
    if (lit) {
      const c = G.p.cols.findIndex((col) => col.id === lit.id);
      if (c >= 0) tint(c, 0.18 * Math.max(0, 1 - (performance.now() - lit.t) / 900));
    }
    if (S.hoverCol !== null && S.hoverCol < G.n) tint(S.hoverCol, 0.04);
    for (const [unit, strong] of [[S.sel, true], [S.hover, false]]) {
      if (unit === null || (strong === false && unit === S.sel)) continue;
      // Its dot in each column, marked; nothing joins them.
      const at = [];
      for (const points of G.pts) {
        const i=points.indexOf(unit);
        if (i>=0) at.push([points.x[i],points.y[i]]);
      }
      if (!at.length) continue;
      const color = T[X.sideKey(data.units[unit].g)] || T.ink;
      const m = mark();
      for (const [x, y] of at) {
        ctx.beginPath(); ctx.arc(x, y, 4.6 * m, 0, Math.PI * 2); ctx.fillStyle = T.bg; ctx.fill();
        ctx.beginPath(); ctx.arc(x, y, 3.2 * m, 0, Math.PI * 2); ctx.fillStyle = color; ctx.fill();
        // A ring makes it easy to find in each violin: thicker for the selected compilation.
        ctx.beginPath(); ctx.arc(x, y, (strong ? 6.2 : 5.6) * m, 0, Math.PI * 2); ctx.strokeStyle = T.ink; ctx.lineWidth = (strong ? 1.6 : 1) * m; ctx.stroke();
      }
      // Its own time in each column's strip.
      const h = G.TL.y1 - G.TL.y0, hw = G.half * 0.5;
      ctx.fillStyle = T.ink;
      ctx.globalAlpha = strong ? 0.75 : 0.85;
      G.p.cols.forEach((col, c) => {
        if (col.root) return;
        X.M.visitFrames(data,col.base,unit,(a,b)=>{
          ctx.fillRect(G.xOf(c)-hw,G.TL.y0+a*h,2*hw,Math.max(1,(b-a)*h));
        });
      });
      ctx.globalAlpha = 1;
    }
  }

  // ---------------------------------------------------------------------------------------------------------
  // Pointer.

  // The column across from x on the layer, none in the gap before the second tree.
  function colOfX(lx) {
    let u = (lx - AX) / G.colW;
    if (G.two >= 0 && u >= G.two) { if (u < G.two + GAP) return null; u -= GAP; }
    const c = Math.floor(u);
    return c >= 0 && c < G.n ? c : null;
  }
  // In layer coordinates; within 7 px on screen, or a dot's own size when zoomed in close.
  function nearestDot(px, py) {
    if (!G || py < G.V.y0 - 6 || py > G.V.y1 + 6) return null;
    const c = colOfX(px);
    if (c === null) return null;
    const pp = G.pts[c];
    if (!pp) return null;
    let best = -1, bd = Math.max((DOT_R + 1) * mark(), 7 / Z.z) ** 2;
    for (let k = 0; k < pp.unit.length; k++) {
      const dx = pp.x[k] - px, dy = pp.y[k] - py, d = dx * dx + dy * dy;
      if (d <= bd) { bd = d; best = k; }
    }
    return best<0 ? null : {unit:pp.unit[best],c};
  }

  // Two lines: the compilation, its group and compile time; the part, with what the axis shows first.
  function dotTip(hit) {
    const u = data.units[hit.unit], col = G.p.cols[hit.c], side = X.sideKey(u.g), T = X.T;
    const ms = X.colMs(hit.unit, col, true), total = X.totalMs(hit.unit, true), share = X.fmtPct(ms / total);
    const main=S.mode==='parent' ? X.phaseStats.format(ms/X.denominator(col,'parent')(hit.unit),'parent') : S.mode==='share' ? share : X.fmtMs(ms);
    const aside=S.mode==='ms' ? share : X.fmtMs(ms);
    return `<div class="tt">${X.glyph(side === 'left' || side === 'right' ? side : 'marker', T[side])}<b>${X.esc(u.l)}</b>`
      + `<span>${X.esc(X.groupName(u.g))} · ${X.fmtMs(total)}${X.proj() ? `, what-if ${X.fmtMs(X.totalMs(hit.unit, false))}` : ''}</span></div>`
      + `<div class="tt"><span class="part">${X.esc(col.label)}</span><b>${main}</b><span>${aside}</span></div>`;
  }

  // The column at a point of the layer, by where it is across: along the violins and the tree, and in the strips.
  function colAt(lx, ly) {
    if (!G || lx < AX || lx >= G.END) return null;
    const along = (ly >= G.V.y0 - 6 && ly <= G.TR.y0 + G.labelY) || (ly >= G.TL.y0 && ly <= G.TL.y1);
    return along ? colOfX(lx) : null;
  }
  // Where a column's line meets its name, on the stage.
  const tipOf = (c) => ({ x: Z.x + G.xOf(c) * Z.z, y: Z.y + (G.TR.y0 + G.labelY - 2) * Z.z });

  // Show the measured values immediately. Simulating a removal can visit
  // every matching route, so wait for hover intent before computing transfers.
  let details;
  function cancelDetails() {
    if (!details) return;
    clearTimeout(details.timer);
    details=null;
    X.edit.highlight([]);
  }
  function phaseTip(phase,html,px,py) {
    const id=phase.id, parent=X.layout.modelParent(id);
    if (phase.root || X.layout.isRest(id) || !parent) {
      cancelDetails();
      X.tipHtml(html,px,py);
      return;
    }
    if (details?.phase!==phase || details.html!==html) {
      cancelDetails();
      const state=details={phase,html,extra:''};
      state.timer=setTimeout(()=>{
        if (state!==details || S.view!=='violins' || $('tip').hidden || X.edit.open) {cancelDetails();return;}
        const preview=X.layout.author.preview(parent,id,true);
        state.extra=X.edit.removalTable(preview);
        X.edit.highlight(preview.transfers.map(m=>m.owner),true);
        X.tipHtml(html+state.extra,state.px,state.py);
      },160);
    }
    details.px=px;details.py=py;
    X.tipHtml(html+details.extra,px,py);
  }

  // px, py: on the stage; the figure's own coordinates come from the zoom.
  function move(e, px, py) {
    if (drag) { pan(px, py); return; }
    if (!G) return;
    if (lift) { carry(e, px, py); return; }
    // Over a pill or the factors, nothing under them is hovered.
    if (e.target.closest && e.target.closest('[data-pill], #v-factor-menu')) {
      cancelDetails();
      if (S.hover !== null) { S.hover = null; X.schedule(drawHover); }
      pad.classList.remove('on-dot');
      X.hideTip();
      return;
    }
    const [lx, ly] = toLayer(px, py);
    const colEl = e.target.closest && e.target.closest('[data-col]');
    const col = colEl ? Number(colEl.dataset.col) : null;
    // Lit anywhere along it, as a click there opens its card.
    const lit = col !== null ? col : e.target.closest && e.target.closest('.hit') ? null : colAt(lx, ly);
    let dirty = false;
    if (lit !== S.hoverCol) { S.hoverCol = lit; dirty = true; }
    let hit = null;
    if (col === null && !(e.target.closest && e.target.closest('[data-open], [data-add]'))) hit = nearestDot(lx, ly);
    const unit = hit ? hit.unit : null;
    if (unit !== S.hover) { S.hover = unit; dirty = true; }
    pad.classList.toggle('on-dot', !!hit);
    if (hit) {cancelDetails();X.tipHtml(dotTip(hit), px, py);}
    else if (lit !== null && (col !== null || (ly >= G.V.y0 && ly <= G.V.y1))) {
      const lines = [G.p.cols[lit].label];
      const fmt = S.mode === 'ms' ? X.fmtMs : X.fmtPct;
      const median = (name, measured, simulated) => {
        const value = Number.isFinite(measured.median) ? fmt(measured.median) : 'N/A';
        lines.push(name+' · median '+value+(simulated && simulated.median !== measured.median && Number.isFinite(simulated.median) ? ' · what-if '+fmt(simulated.median) : ''));
      };
      for (const side of ['left','right']) {
        const h = G.p.model.cols[lit].halves[side];
        if (h.units.length) median(X.sideNames(side),h,G.p.simulated?.cols[lit].halves[side]);
      }
      for (const series of G.p.outlines) median(X.groupName(series.id),series.columns[lit].measured,series.columns[lit].simulated);
      const delta = X.comparison.phaseTip(G.p.cols[lit]);
      if (delta) lines.push(delta);
      phaseTip(G.p.cols[lit],lines.map(line=>'<div>'+esc(line)+'</div>').join(''),px,py);
    } else {cancelDetails();X.hideTip();}
    // Keep the control visible while crossing the gap above the dot layer.
    // A zoomed plot may extend under the pinned control. Never put it on
    // the dot the user is about to select.
    const overPlot=lx>=AX && lx<G.END && ly>=G.V.y0-FACTOR_SPACE && ly<=G.V.y1+6;
    showPill(col ?? (overPlot && !(hit && py<pillTop()+20) ? colOfX(lx) : null));
    const along = col !== null ? col : colAt(lx, ly);
    const treeButton = e.target.closest?.('[data-open],[data-add],[data-unhide],[data-clear-children]');
    X.edit.showHide(!treeButton && along !== null && !G.p.cols[along].root ? Object.assign({ id: G.p.cols[along].id, label: G.p.cols[along].label }, tipOf(along)) : null);
    pad.classList.toggle('on-col', !hit && lit !== null);
    if (dirty) X.schedule(drawHover);
  }
  function leave(e) {
    cancelDetails();
    if (!e?.target?.closest?.('#v-add')) X.edit.highlight([]);
    // Off the stage, a carried name is dropped nowhere; over the controls, it is still carried.
    if (lift) { if (!e) letGo(); return; }
    if (S.hover !== null || S.hoverCol !== null) { S.hover = null; S.hoverCol = null; X.schedule(drawHover); }
    X.hideTip();
    showPill(null);
    if (!(e && e.target && e.target.closest && e.target.closest('#v-actions'))) X.edit.showHide(null);
  }

  // ---------------------------------------------------------------------------------------------------------
  // What-if. A part's factor shows in a pill at the top of its column: always once it is changed, and under the
  // pointer while it is ×1. A click puts the factors in a row there, which stays put until a click elsewhere or Esc.

  let menuId = null;
  const FACTOR_SPACE=26;
  const factorOf = (id) => (S.factors.has(id) ? S.factors.get(id) : 1);
  const pillX = (c) => Z.x + G.xOf(c) * Z.z;
  const pillTop = () => Math.max(Z.y + G.V.y0*Z.z - FACTOR_SPACE, G.header);
  const pillTitle = (col) => `What if ${col.label} took longer or shorter`;

  function showPill(c) {
    const col = c === null || !G ? null : G.p.cols[c];
    if (!col || col.root || col.independent || X.layout.isRest(col.id) || drag || menuId !== null || factorOf(col.id) !== 1) { pill.hidden = true; return; }
    if (!pill.hidden && pill.dataset.pill === String(c)) return;
    pill.dataset.pill = String(c);
    pill.title = pillTitle(col);
    pill.hidden = false;
    pill.style.left = `${Math.round(pillX(c))}px`;
    pill.style.top = `${Math.round(pillTop())}px`;
  }
  function placePills() {
    if (!G) return;
    const top = Math.round(pillTop());
    let html = '';
    G.p.cols.forEach((col, c) => {
      const f = col.root || col.independent || X.layout.isRest(col.id) ? 1 : factorOf(col.id);
      if (f === 1 || col.id === menuId) return;
      html += `<button type="button" class="whatif-pill set" data-pill="${c}" title="${esc(pillTitle(col))}" style="left:${Math.round(pillX(c))}px;top:${top}px">${X.fmtFactor(f)}</button>`;
    });
    if (pills.innerHTML !== html) pills.innerHTML = html;
    if (menuId !== null) placeMenu();
  }
  function placeMenu() {
    const c = G.p.cols.findIndex((col) => col.id === menuId);
    if (c < 0) { closeMenu(); return; }
    const f = factorOf(menuId);
    if (menu.dataset.part !== menuId) {
      menu.dataset.part = menuId;
      menu.setAttribute('aria-label', `What if ${G.p.cols[c].label} took this many times its time`);
      menu.innerHTML = '<button type="button" data-step="-1" aria-label="Less" title="Less (↓)">−</button>'
        + '<label class="custom" title="Any factor from 0 to 100: type it and press Enter">×<input inputmode="decimal" autocomplete="off" spellcheck="false" aria-label="Factor"></label>'
        + '<button type="button" data-step="1" aria-label="More" title="More (↑)">+</button>';
    }
    const input = menu.querySelector('input');
    if (document.activeElement !== input || input.value === '') input.value = String(X.round3(f));
    else if (Number(input.value.replace(/^[x×*]\s*/i, '')) !== f) { input.value = String(X.round3(f)); input.select(); }
    menu.classList.toggle('set', f !== 1);
    menu.hidden = false;
    const w = menu.offsetWidth;
    menu.style.left = `${Math.round(clamp(pillX(c) - w / 2, 8, G.W - w - 8))}px`;
    menu.style.top = `${Math.round(pillTop() - 4)}px`;
  }
  function openMenu(c) {
    if (G.p.cols[c].independent || X.layout.isRest(G.p.cols[c].id)) return;
    menuId = G.p.cols[c].id;
    pill.hidden = true;
    placePills();
    const input = menu.querySelector('input');
    input.focus({ preventScroll: true });
    input.select();
  }
  // − and + step through the usual factors; past ×3 each step is half as much again.
  function stepFactor(dir) {
    const f = factorOf(menuId), eps = 1e-9;
    const next = dir < 0 ? [...X.STOPS].reverse().find((s) => s < f - eps) : X.STOPS.find((s) => s > f + eps);
    X.setFactor(menuId, next !== undefined ? next : dir < 0 ? 0 : Math.min(100, X.round3(f * 1.5)));
  }
  function closeMenu() {
    if (menuId === null) return false;
    menuId = null;
    menu.hidden = true;
    delete menu.dataset.part;
    placePills();
    return true;
  }

  let cardSoon = 0, press = null;
  function click(e, px, py) {
    // A click can truncate fractional pointer coordinates. In dense clouds
    // even a fraction of a CSS pixel can change which dot was under the tip.
    if (press && e.detail && Math.abs(px-press.px)<1 && Math.abs(py-press.py)<1) {
      ({px,py}=press);
    }
    press=null;
    if (dragged) { dragged = false; return; }
    const pillEl = e.target.closest && e.target.closest('[data-pill]');
    if (pillEl) { openMenu(Number(pillEl.dataset.pill)); return; }
    const step = e.target.closest && e.target.closest('[data-step]');
    if (step) { stepFactor(Number(step.dataset.step)); return; }
    if (e.target.closest && e.target.closest('#v-factor-menu')) return;
    const clear=e.target.closest?.('[data-clear-children]');if(clear){X.layout.clearChildren(clear.dataset.clearChildren);return;}
    const unhide=e.target.closest?.('[data-unhide]');if(unhide){X.edit.openHidden(X.layout.skippedAbove(unhide.dataset.unhide),unhide.getBoundingClientRect());return;}
    const open = e.target.closest && e.target.closest('[data-open]');
    if (open) {
      const id = open.dataset.open;
      if (X.layout.open(id)) X.layout.collapse(id); else X.layout.expand(id);
      return;
    }
    const add = e.target.closest && e.target.closest('[data-add]');
    if (add) { X.edit.openAdd(add.dataset.add, add.getBoundingClientRect()); return; }
    const colEl = e.target.closest && e.target.closest('[data-col]');
    const [lx, ly] = toLayer(px, py), hit=colEl ? null : nearestDot(lx, ly);
    const along = colEl ? Number(colEl.dataset.col) : hit ? null : colAt(lx, ly);
    // Picked violins: Shift and a click along another picks it too; any other click lets them go.
    if (e.shiftKey && along !== null && !G.p.cols[along].root) { X.edit.pick(G.p.cols[along].id); return; }
    if (X.picked.size) { X.edit.clearPicked(); return; }
    if (colEl) {
      const col = G.p.cols[Number(colEl.dataset.col)];
      // A click alone opens its card, a moment later, so that a double-click renames it instead.
      clearTimeout(cardSoon);
      if (e.detail > 1) return;
      const rect = colEl.getBoundingClientRect();
      cardSoon = setTimeout(() => X.openCard(col.id, rect), 220);
      return;
    }
    if (hit) { X.select(hit.unit); return; }
    // Anywhere else along a violin's column, its card; outside the columns, the selection goes.
    const c = colAt(lx, ly);
    if (c !== null) X.openCard(G.p.cols[c].id, { left: e.clientX, right: e.clientX, top: e.clientY, bottom: e.clientY });
    else if (ly >= G.V.y0 - 6 && ly <= G.V.y1 + 6 && S.sel !== null) X.select(null);
  }

  // ---------------------------------------------------------------------------------------------------------
  // Zoom.

  // Native rails resize with the stage, before its ResizeObserver redraw.
  // Accept both axes together and clamp them against the current viewport.
  function readScroll() {
    const horizontal=$('v-scroll'), vertical=$('v-scroll-y');
    const x=horizontal.hidden ? Z.x : -horizontal.scrollLeft;
    const y=vertical.hidden ? Z.y : -vertical.scrollTop;
    if (Math.abs(x-Z.x)<1 && Math.abs(y-Z.y)<1) return false;
    cancelAnimationFrame(fitFrame);
    Z.x=x; Z.y=y;
    return true;
  }
  function scrollLayers() {
    if (!G || S.view!=='violins' || !readScroll()) return;
    if (G.W!==root.clientWidth || G.H!==root.clientHeight) render();
    else zoomed();
  }

  // Never smaller than the view, and never past the figure's edges or above where it starts.
  function clampZoom(W, H, top) {
    Z.z = clamp(Z.z, 1, MAX_ZOOM);
    Z.x = clamp(Z.x, W - contentWidth * Z.z, 0);
    Z.y = clamp(Z.y,H-contentHeight*Z.z,top*(1-Z.z));
    // Zoomed in, the figure stays below the controls.
    root.style.clipPath = Z.z > 1 || Z.y<0 ? `inset(${Math.max(0, top - 8)}px 0 0 0)` : '';
    root.classList.toggle('zoomed', Z.z > 1);
  }
  // The SVGs show the part of the figure in view; the pad that takes the pointer covers the plot where it shows.
  function placeLayers() {
    const { W, H, pad: P } = G;
    for (const el of [under, over]) el.setAttribute('viewBox', [-Z.x / Z.z, -Z.y / Z.z, W / Z.z, H / Z.z].map((v) => v.toFixed(3)).join(' '));
    pad.style.transform = `translate(${Math.round(Z.x + P.x * Z.z)}px, ${Math.round(Z.y + P.y * Z.z)}px)`;
    pad.style.width = `${Math.round(P.w * Z.z)}px`;
    pad.style.height = `${Math.round(P.h * Z.z)}px`;
    for (const c of G.controls) {
      const control=$(c.id);
      control.hidden=false;
      control.style.width=c.w+'px';
      control.style.transform=`translate(${Z.x+c.x*Z.z}px,${Z.y+c.y*Z.z}px) scale(${Z.z}) rotate(${c.angle}deg) translateY(-50%)`;
    }
    const scroll=$('v-scroll');
    scroll.hidden=contentWidth*Z.z<=W+1;
    scroll.firstElementChild.style.width=Math.ceil(contentWidth*Z.z)+'px';
    if (!scroll.hidden && Math.abs(scroll.scrollLeft+Z.x)>=1) scroll.scrollLeft=-Z.x;
    const vertical=$('v-scroll-y');
    vertical.hidden=contentHeight*Z.z<=H+1;
    if (!vertical.hidden) {
      const top=X.contentTop();
      vertical.style.top=top+'px';
      vertical.firstElementChild.style.height=Math.ceil(contentHeight*Z.z-top)+'px';
      if (Math.abs(vertical.scrollTop+Z.y)>=1) vertical.scrollTop=-Z.y;
    }
    placePills();
  }
  // The canvases include a margin outside the viewport. Transform the
  // existing pixels while panning inside it. During zoom refresh at the
  // new device resolution on settle, or earlier if the viewport escapes.
  function reuseCanvas(canvas,v) {
    if (!v) return false;
    const k=Z.z/(v.z || 1), x=Z.x+v.x*Z.z, y=Z.y+v.y*Z.z;
    // Pinch and wheel bursts can traverse several octaves. Re-rasterizing
    // at a fixed scale ratio stalls the gesture even when the canvas still
    // covers the viewport. Redraw at full resolution as soon as it settles.
    if (x>1 || y>1 ||
        x+v.w*Z.z<G.W-1 || y+v.h*Z.z<G.H-1) return false;
    canvas.style.transform=`translate(${x}px,${y}px) scale(${k})`;
    return true;
  }
  let frame=0, settle=0, fitFrame=0;
  function zoomed() {
    if (!G) return;
    clampZoom(G.W, G.H, X.contentTop());
    placeLayers();
    X.hideTip();
    pill.hidden = true;
    closeMenu();
    if (!frame) frame=requestAnimationFrame(()=>{
      frame=0;
      if (!G || S.view!=='violins') {lastKey=null;return;}
      clearTimeout(settle);settle=0;
      if (!reuseCanvas($('v-dots'),dotView) || !reuseCanvas(heat,heatView)) rezoom();
      else {
        drawHover();
        if ((dotView.z || 1)!==Z.z) settle=setTimeout(rezoom,100);
      }
    });
  }
  function zoomAt(px, py, f) {
    const z = clamp(Z.z * f, 1, MAX_ZOOM), k = z / Z.z;
    Z.x = px - (px - Z.x) * k; Z.y = py - (py - Z.y) * k; Z.z = z;
    zoomed();
  }
  // Ctrl and the wheel, or a pinch, zoom about the pointer; zoomed in, the wheel pans. True when it was used.
  function wheel(e, px, py) {
    if (!G) return false;
    cancelAnimationFrame(fitFrame);
    const scale=e.deltaMode===1 ? 16 : e.deltaMode===2 ? G.H : 1;
    if (e.ctrlKey || e.metaKey) { zoomAt(px,py,Math.exp(-clamp(e.deltaY*scale,-50,50)*.01)); return true; }
    const dx=(e.shiftKey ? (e.deltaX || e.deltaY) : e.deltaX)*scale;
    if (Z.z===1 && (!dx || contentWidth<=G.W) && (e.shiftKey || !e.deltaY || contentHeight<=G.H+1)) return false;
    Z.x -= dx;
    Z.y -= e.shiftKey ? 0 : e.deltaY*scale;
    zoomed();
    return true;
  }
  // Zoomed in, dragging pans; a drag is not a click.
  let drag = null, dragged = false;
  function down(e, px, py) {
    cancelDetails();
    cancelAnimationFrame(fitFrame);
    clearTimeout(cardSoon);
    press={px,py};
    dragged = false;
    const name = e.target.closest && e.target.closest('[data-col]');
    const button = e.target.closest?.('.hit:not([data-col]), [data-pill], #v-factor-menu');
    const c = name ? Number(name.dataset.col) : !button && Z.z === 1 ? colAt(...toLayer(px, py)) : null;
    if (c !== null && G && !e.shiftKey && !G.p.cols[c].root) { lift = { c, px, py, moved: false, to: null }; return false; }
    if (Z.z === 1 || (e.target.closest && e.target.closest('.hit, [data-pill], #v-factor-menu'))) return false;
    drag = { px, py, x: Z.x, y: Z.y, moved: false };
    return true;
  }
  function pan(px, py) {
    const dx = px - drag.px, dy = py - drag.py;
    if (!drag.moved && dx * dx + dy * dy < 16) return;
    drag.moved = true;
    root.classList.add('panning');
    Z.x = drag.x + dx; Z.y = drag.y + dy;
    zoomed();
  }
  function up(drop=true) {
    if (!drop) dragged=true;
    if (lift) { letGo(drop); return; }
    if (!drag) return;
    dragged = !drop || drag.moved;
    drag = null;
    root.classList.remove('panning');
  }
  // Names group or receive a subtree. Between-column drops insert at the selected
  // branch level; ordinary column bodies retain the broad sibling-reorder target.
  let lift = null;
  function insertionSlots() {
    const slots = [], cols = G.p.cols;
    const add = (parent, children, y, end) => {
      let depth=0;
      for (let id=parent;id && id!==X.ROOT2;id=X.layout.modelParent(id)) depth++;
      children.forEach((c) => slots.push({ parent, before: cols[c].id, x: G.xOf(c) - G.colW / 2, y, depth }));
      slots.push({ parent, before: null, x: end, y, depth });
    };
    const byParent=new Map();
    cols.forEach((col,c)=>{
      const parent=X.layout.modelParent(col.id);
      if (!byParent.has(parent)) byParent.set(parent,[]);
      byParent.get(parent).push(c);
    });
    cols.forEach((col, c) => {
      if (X.layout.isRest(col.id) || (!col.root && !X.layout.open(col.id))) return;
      const parent=col.root ? X.layout.rootKey() : col.id;
      add(parent, byParent.get(parent) || [], G.nodeY(G.depth[c]), G.xOf(G.ends[c])+G.colW/2);
    });
    // Hidden intermediate parents still own their children. Keep their sibling
    // insertion targets, alongside targets on the visible containing branch.
    const visible = new Set(cols.map(col => col.root ? X.layout.rootKey() : col.id));
    for (const [parent,indices] of byParent) {
      if (!parent || parent===X.ROOT2 || visible.has(parent)) continue;
      const children=indices.filter(c=>!X.layout.isRest(cols[c].id));
      if (children.length) add(parent, children, G.nodeY(Math.max(0, G.depth[children[0]] - 1)), G.xOf(G.ends[children.at(-1)]) + G.colW / 2);
    }
    const projections = cols.flatMap((col, c) => col.parent === X.ROOT2 && !X.layout.isRest(col.id) ? [c] : []);
    if (projections.length) add(X.ROOT2, projections, G.nodeY(0), G.xOf(G.ends[projections.at(-1)]) + G.colW / 2);
    return slots;
  }
  function carry(e, px, py) {
    const dx = px - lift.px, dy = py - lift.py;
    if (!lift.moved && dx * dx + dy * dy < 25) return;
    const draggedId = G.p.cols[lift.c].id;
    if (!lift.moved) {
      lift.moved = true;
      $('stage').setPointerCapture(e.pointerId);
      lift.multi = X.picked.has(draggedId) && X.picked.size > 1;
      lift.ids = lift.multi ? X.layout.selectionRoots(X.picked) : [draggedId];
      const roots = new Set(lift.ids);
      lift.columns = G.p.cols.flatMap((col,c) => roots.has(col.id) ? [c] : []);
      const sources = new Set(lift.ids.map(id => X.layout.sourceKey(id)));
      const allowed = lift.ids.map(id => new Set([X.layout.modelParent(id), ...X.layout.destinations(id).map(d => d.id)]));
      lift.allowed = new Set([...allowed[0]].filter(parent => allowed.every(set => set.has(parent)) &&
        (parent === X.ROOT2 || sources.size === lift.ids.length)));
      const mainCount = lift.ids.filter(id => X.layout.treeOf(id) === 1).length;
      lift.toProjections = mainCount > 0;
      lift.copyVerb = mainCount === lift.ids.length ? 'Copy' : 'Move and copy';
      lift.slots = insertionSlots();
      root.classList.add('lifting');
      X.hideTip();
      pill.hidden = true;
      X.edit.showHide(null, true);
      clearTimeout(cardSoon);
    }
    const [lx, ly] = toLayer(px, py), cols = G.p.cols;
    const from = lift.columns.includes(lift.c) ? cols[lift.c] : cols[lift.columns[0]];
    const hit = document.elementFromPoint(e.clientX, e.clientY);
    const el = hit?.closest('[data-col]'), add = hit?.closest('[data-add]');
    // Below the branch endpoints, hit-test along the slanted labels. Their gaps
    // continue the column boundaries even though the mouse is left of the plot.
    const inNames = ly > G.TR.y0 + G.labelY && ly < G.TR.y1;
    const columnX = inNames ? lx + (ly - G.TR.y0 - G.labelY) / Math.tan(ANGLE) : lx;
    const c = el ? Number(el.dataset.col) : colAt(columnX, inNames ? G.TR.y0 + G.labelY : ly), onto = c !== null ? cols[c] : null;
    lift.insert = null; lift.merge = null; lift.target = null; lift.copy = false; lift.to = null;
    let say = null;
    const duplicateReason = parent => {
      const existing = X.layout.configuredChildren(parent).find(id => id !== from.id && X.layout.sourceKey(id) === X.layout.sourceKey(from.id));
      return existing ? `Already ${X.layout.shown(existing) ? 'included' : 'hidden'} in ${X.layout.label(parent)}` : null;
    };
    const insert = (slot) => {
      if (!lift.allowed.has(slot.parent) || (!lift.multi && slot.before === from.id)) return false;
      lift.insert = slot;
      lift.copy = slot.parent === X.ROOT2 && lift.toProjections;
      const children = X.layout.configuredChildren(slot.parent).filter(id => !lift.ids.includes(id));
      const last = children.at(-1);
      const where = slot.before ? `before ${X.layout.label(slot.before)}` : last ? `after ${X.layout.label(last)}` : 'at the start';
      say = `${lift.copy ? lift.copyVerb : 'Move'} ${where} · ${X.layout.label(slot.parent)}`;
      return true;
    };
    // Every boundary has one horizontal band. Going right leaves the deepest
    // branch first. Keep equal-depth targets in their original layout order.
    let gap = null;
    if (ly >= G.V.y0-8 && ly <= G.TR.y1) {
      const valid = lift.slots.filter(s => lift.allowed.has(s.parent) && (lift.multi || s.before !== lift.ids[0]));
      const nearest = valid.reduce((best,s) => !best || Math.abs(s.x-columnX) < Math.abs(best.x-columnX) ? s : best,null);
      const radius = G.colW*.43;
      if (nearest && Math.abs(nearest.x-columnX) <= radius) {
        const levels = valid.filter(s=>Math.abs(s.x-nearest.x)<.5).sort((a,b)=>b.depth-a.depth);
        const fraction = (columnX-nearest.x+radius)/(2*radius);
        // Give the current sibling level the middle of a shared gap. Targets on
        // either side keep their depth order as the pointer moves horizontally.
        const current=levels.findIndex(s=>s.parent===X.layout.modelParent(from.id));
        let index=Math.floor(fraction*levels.length);
        if (current>=0) {
          if (fraction<.4 && current>0) index=Math.floor(fraction/.4*current);
          else if (fraction>.6 && current+1<levels.length) index=current+1+Math.floor((fraction-.6)/.4*(levels.length-current-1));
          else index=current;
        }
        gap=levels[Math.min(levels.length-1,index)];
      }
    }
    const labelY = el && new DOMPoint(e.clientX,e.clientY).matrixTransform(el.getScreenCTM().inverse()).y;
    const onLabel = el && !X.layout.isRest(from.id) && Math.abs(labelY-SIZE/2) <= 2.5;
    if (gap && !add && !onLabel) insert(gap);
    else if (el && !X.layout.isRest(from.id) && onto && onto.id !== from.id && !X.layout.isRest(onto.id)) {
      const duplicate = duplicateReason(onto.root ? X.layout.rootKey() : onto.id);
      if (!lift.multi && duplicate) say = duplicate;
      else if (!lift.multi && X.layout.modelParent(onto.id) === X.layout.modelParent(from.id) && X.layout.canMerge(from.id, onto.id)) {
        lift.merge = onto.id; lift.to = c; say = `Group with ${onto.label}`;
      } else {
        const parent = onto.root ? X.layout.rootKey() : onto.id;
        if (lift.allowed.has(parent)) { lift.target = parent; lift.to = c; say = `Move into ${onto.label}`; }
        else say = duplicateReason(parent);
      }
    } else if (add) {
      const parent = add.dataset.add === X.ROOT ? X.layout.rootKey() : add.dataset.add;
      if (lift.allowed.has(parent)) {
        lift.target = parent; lift.copy = parent === X.ROOT2 && lift.toProjections;
        say = `${lift.copy ? lift.copyVerb + ' to' : 'Move into'} ${X.layout.label(parent)}`;
        lift.to = cols.findIndex(col => col.id === parent || (col.root && parent === X.layout.rootKey()));
      }
      else say = duplicateReason(parent);
    } else {
      if (onto && !onto.root && onto.id !== from.id && !X.layout.isRest(onto.id)) {
        const parent = X.layout.modelParent(onto.id), siblings = X.layout.displayOrder(parent);
        const after = Math.abs(lx - G.xOf(c)) < G.colW * .15 ? c > lift.c : lx > G.xOf(c);
        const next = siblings[siblings.indexOf(onto.id) + 1];
        const pi = cols.findIndex(col => col.id === parent || (col.root && parent === X.layout.rootKey()));
        insert({ parent, before: after ? next || null : onto.id,
          x: after ? G.xOf(G.ends[c]) + G.colW / 2 : G.xOf(c) - G.colW / 2,
          y: pi < 0 ? G.nodeY(0) : G.nodeY(G.depth[pi]) });
      }
    }
    X.edit.showLift(lift.ids.length > 1 ? `${lift.ids.length} phases` : X.layout.label(lift.ids[0]), px, py, lift.target, say);
    X.schedule(drawHover);
  }
  function letGo(drop) {
    const l = lift;
    lift = null;
    root.classList.remove('lifting');
    X.edit.showLift(null);
    if (!l.moved) return;
    dragged = true;
    X.schedule(drawHover);
    if (!drop) return;
    const a = l.ids[0];
    try {
      if (l.multi && (l.insert || l.target)) flash(X.layout.dropSelection(l.ids,l.insert?.parent ?? l.target,l.insert?.before));
      else if (l.insert) flash(l.copy ? X.layout.copyOver(a, l.insert.before) : X.layout.transfer(a, l.insert.parent, l.insert.before));
      else if (l.merge) flash(X.layout.merge([a, l.merge], X.layout.suggestName([a, l.merge])));
      else if (l.copy) flash(X.layout.copyOver(a));
      else if (l.target) flash(X.layout.transfer(a, l.target));
    } catch (error) { X.toast(error.message); }
  }
  // Where a change landed, lit for a moment.
  let lit = null;
  function flash(id) {
    lit = { id, t: performance.now() };
    const step = (now) => { drawHover(); if (lit && now - lit.t < 900) requestAnimationFrame(step); else lit = null; };
    requestAnimationFrame(step);
  }
  // A name's place on the stage, for typing over it: where its line meets it, its slant, its length and the zoom.
  function nameAt(id) {
    const c = G ? G.p.cols.findIndex((col) => col.id === id) : -1;
    if (c < 0) return null;
    return { x: Z.x + (G.xOf(c) + 3) * Z.z, y: Z.y + (G.TR.y0 + G.labelY) * Z.z, z: Z.z, deg: Number(G.deg), len: G.lens[c], size: SIZE };
  }

  // All of it again, gliding there.
  function fit() {
    cancelAnimationFrame(fitFrame);
    if (Z.z===1 && !Z.x && !Z.y) return;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
      Z.z=1; Z.x=Z.y=0; zoomed(); return;
    }
    const from = { ...Z }, start = performance.now();
    const step = (now) => {
      const t = Math.min(1, (now - start) / 220), e = 1 - Math.pow(1 - t, 3);
      Z.z = from.z + (1 - from.z) * e; Z.x = from.x * (1 - e); Z.y = from.y * (1 - e);
      zoomed();
      if (t<1) fitFrame=requestAnimationFrame(step);
    };
    fitFrame=requestAnimationFrame(step);
  }
  function dbl(e, px, py) {
    const name = e.target.closest && e.target.closest('[data-col]');
    if (name) {
      clearTimeout(cardSoon);
      const col = G.p.cols[Number(name.dataset.col)];
      if (!col.root) { X.panel.closeCard(); X.edit.rename(col.id); }
      return;
    }
    const [lx, ly] = toLayer(px, py);
    if (!(e.target.closest && e.target.closest('.hit, [data-pill], #v-factor-menu')) && !nearestDot(lx, ly)) fit();
  }

  // The canvases again, at the density the screen and the zoom need, over what is now on screen.
  function rezoom() {
    clearTimeout(settle);
    settle=0;
    if (!G || S.view!=='violins') {lastKey=null;return;}
    dotView=view(G.W,G.H);
    points.resize(G.W,G.H,dotView);
    drawHeat();
    drawHover();
  }

  // The dots drawn again now, for a picture taken in the same moment: the GPU keeps no frame once shown.
  const redrawDots = () => { if (settle) rezoom(); else points.redraw(); };
  function invalidate() {
    cancelDetails();
    lastKey=null;
    // A rules update can replace the columns while this view is hidden.
    // Stop reading strips from the previous layout even without a render.
    if (G && G.layoutVersion!==X.layout.version) pendingDots=null;
  }
  X.violins = { init, render, finishDots, drawHover, move, leave, click, rezoom, wheel, down, up, dbl, fit, nameAt, flash, redrawDots, invalidate, get zoomed() { return Z.z > 1; }, get G() { return G; },
    closeMenu, get menuOpen() { return menuId !== null; } };
})();
