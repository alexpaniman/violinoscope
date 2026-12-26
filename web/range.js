// Duration filter, histogram and breakdown. Only a committed range
// changes other views. Pointer movement previews a local draft.
(function () {
  'use strict';
  const X = window.TX, S = X.S, data = X.data;
  const { $, esc, clamp, n1 } = X;
  let commit;
  let RC = null, drag = null;
  function rangeDomain() {
    const key = JSON.stringify(S.side);
    if (RC && RC.key === key) return RC;
    const all = X.unitsInView(false), units = all.units;
    let lo=Infinity, hi=-Infinity, zero=false;
    for (const i of units) {
      const ms=data.units[i].ms;
      if (!ms) {zero=true;continue;}
      const v=Math.log10(ms);
      lo=Math.min(lo,v);hi=Math.max(hi,v);
    }
    if (!Number.isFinite(lo)) {lo=0;hi=zero ? 0 : 3;}
    // Keep every positive duration on the logarithmic scale. A separate
    // stop represents measured zeros, including when a handle is dragged.
    const stop=lo-1;
    if (zero) lo=stop;
    const log=ms=>ms>0 ? Math.log10(ms) : stop;
    const value=l=>zero && l<=stop ? 0 : 10**l;
    lo -= 0.03; hi += 0.03;
    const NB = 64, counts = new Float64Array(NB);
    const bin=l=>clamp(Math.floor((l-lo)/(hi-lo)*NB),0,NB-1);
    for (const i of units) counts[bin(log(data.units[i].ms))]++;
    RC={key,lo,hi,zero,stop,log,value,bin,bounds:[value(lo),value(hi)],counts,NB,all,dom:null,domSvg:null};
    return RC;
  }

  // The filter's chip says what the range is; the card with the histogram opens under it.
  function renderChip() {
    const r = S.range;
    const labels = r?.map(X.round3);
    const bounds = labels && labels[0]===labels[1] ? r : labels;
    $('range-value').textContent = r ? bounds.join('–')+' ms' : 'all';
    $('range-chip').classList.toggle('on', !!r);
    $('range-clear').hidden = !r;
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
    rc.source ||= yield* bucketShares(rc);
    rc.dom=yield* coarsen(rc.source,limit);
    rc.limit=limit;
    rc.domSvg=null;
    rc.cum=null;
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
  // The rug is visual context. Keep at most one mark at each position
  // resolvable by the 3× export. All units still contribute to the bins.
  function rug(rc,w,xOfUnit,y0,y1,T) {
    if (rc.rug?.width===w) return rc.rug.svg;
    const ticks=new Map(), markers=new Map();
    for (const i of rc.all.right) {
      const x=xOfUnit(i);
      ticks.set(Math.round(x*3),x);
    }
    for (const units of rc.all.markers.values()) for (const i of units) {
      const x=xOfUnit(i), slot=Math.round(x*3);
      markers.delete(slot);
      markers.set(slot,i);
    }
    const path=Array.from(ticks.values(),x=>`M${x} ${y0}V${y1}`).join('');
    let svg=path ? `<path d="${path}" stroke="${T.right}" stroke-opacity="0.8"/>` : '';
    for (const i of markers.values()) {
      const color=T[X.sideKey(data.units[i].g)];
      svg+=`<circle cx="${xOfUnit(i)}" cy="${(y0+y1)/2}" r="3" fill="${T.surface}" stroke="${color}" stroke-width="1.5"/>`;
    }
    rc.rug={width:w,svg};
    return svg;
  }
  function renderCard() {
    const rc = rangeDomain(), card = $('rangecard'), svg = $('range-svg'), T = X.T;
    const picture=$('range-picture');
    if (!X.layout.ready) { picture.disabled=true;svg.innerHTML = ''; return; }
    const W=svg.clientWidth || card.clientWidth-24, PAD=7;
    const labels=clamp(W*.32,105,310), w=Math.max(1,W-2*PAD-labels), END=PAD+w;
    const xOfL=l=>PAD+(l-rc.lo)/(rc.hi-rc.lo)*w;
    const HIST=30,RUG0=34,RUG1=41,DOM0=RUG1+8;
    const room=Math.max(72,innerHeight-svg.getBoundingClientRect().top-DOM0-17-30);
    const DOMH=clamp(184+(W-400)*.15+cardSize.extraHeight,72,room);
    const limit=Math.max(2,Math.floor(Math.min(DOMH/14,W/34)));
    const empty=!rc.all.left.length && !rc.all.right.length;
    const waiting=X.scenarioOn() && !X.proj();
    if (!empty && !waiting) prepare(rc,limit);
    picture.disabled=waiting || !!rc.pending || !!rc.error;
    const AXY = DOM0 + DOMH + 13, Ht = AXY + 4;
    const out = [];
    const r = drag ? drag.range : S.range;
    const xa = xOfL(r?.[0] ? clamp(rc.log(r[0]),rc.lo,rc.hi) : rc.lo);
    const xb = xOfL(r ? clamp(rc.log(r[1]),rc.lo,rc.hi) : rc.hi);
    const peak = Math.log1p(Math.max(...rc.counts));
    let inside = '', outside = '';
    for (let b = 0; b < rc.NB; b++) {
      if (!rc.counts[b]) continue;
      const h = Math.max(1.5, Math.log1p(rc.counts[b]) / peak * HIST), x0 = PAD + b / rc.NB * w, bw = w / rc.NB;
      const d = `M${n1(x0 + 0.5)} ${n1(HIST)}v${n1(-h)}h${n1(Math.max(1, bw - 1))}v${n1(h)}Z`;
      const selected=rc.zero && b===rc.bin(rc.stop) ? !r || r[0]===0 : x0+bw/2>=xa && x0+bw/2<=xb;
      if (selected) inside += d; else outside += d;
    }
    out.push(`<path d="${outside}" fill="${T.faint}" fill-opacity="0.45"/><path d="${inside}" fill="${T.ink}" fill-opacity="0.7"/>`);
    // With a what-if, its compile times as an outline over the measured ones, on the same buckets.
    if (X.proj()) {
      const proj = new Float64Array(rc.NB);
      for (const i of rc.all.units) {
        proj[rc.bin(rc.log(X.totalMs(i,false)))]++;
      }
      const top = Math.max(peak, Math.log1p(Math.max(...proj)));
      let d = `M${n1(PAD)} ${HIST}`;
      for (let b = 0; b < rc.NB; b++) {
        const y = proj[b] ? HIST - Math.max(1.5, Math.log1p(proj[b]) / top * HIST) : HIST;
        d += `V${n1(y)}H${n1(PAD + (b + 1) / rc.NB * w)}`;
      }
      out.push(`<path d="${d}V${HIST}" fill="none" stroke="${T.m3}" stroke-width="1.5" stroke-linejoin="round"><title>${esc(X.UNIT)} times if the what-if held</title></path>`);
    }
    const xOfUnit=i=>n1(xOfL(rc.log(data.units[i].ms)));
    out.push(rug(rc,w,xOfUnit,RUG0,RUG1,T));
    if (S.sel !== null) out.push(`<path d="M${xOfUnit(S.sel)} 0V${RUG1}" stroke="${T.sel}" stroke-width="2"/>`);
    svg.setAttribute('aria-busy',String(waiting || !!rc.pending));
    if (rc.dom) {
      const domKey = `${W}|${DOMH}|${T.scheme}`;
      if (!rc.domSvg || rc.domSvg.key !== domKey) rc.domSvg = { key: domKey, svg: dominanceSvg(rc, xOfL, DOM0, DOMH, W).join('') };
      out.push(rc.domSvg.svg);
    } else {
      const status=empty ? 'Choose a dataset for the left or right.' :
        rc.error ? 'Breakdown failed. Reopen to retry.' : 'Calculating breakdown…';
      out.push(X.txt(W/2,DOM0+DOMH/2,status,{anchor:'middle',fill:T.muted,size:12}));
    }
    let edge=-Infinity;
    function tick(e,label) {
      const x=xOfL(e), half=X.textWidth(label,10.5,400)/2;
      const center=Math.max(half,x);
      out.push(`<path d="M${n1(x)} ${n1(AXY-11)}v3" stroke="${T.line}"/>`);
      if (center-half<edge+6) return;
      out.push(X.txt(center,AXY,label,{anchor:'middle',fill:T.muted,size:10.5,tabular:true}));
      edge=center+half;
    }
    if (rc.zero) tick(rc.stop,'0');
    for (let e=Math.ceil(rc.lo);e<=rc.hi;e++)
      if (!rc.zero || e>rc.stop) tick(e,X.decade(10**e));
    // Outside the range: veiled, the parts too; the handles stand on the histogram only.
    const veilH = DOM0 + DOMH;
    if (xa > PAD) out.push(`<rect x="0" y="0" width="${n1(xa)}" height="${veilH}" fill="${T.surface}" fill-opacity="0.62"/>`);
    if (xb < END) out.push(`<rect x="${n1(xb)}" y="0" width="${n1(END + PAD - xb)}" height="${veilH}" fill="${T.surface}" fill-opacity="0.62"/>`);
    for (const x of [xa, xb]) {
      out.push(`<path d="M${n1(x)} 0V${RUG1 + 1}" stroke="${T.ink}" stroke-width="1.5"/>`);
      out.push(`<rect x="${n1(x - 4)}" y="${n1(HIST / 2 - 9)}" width="8" height="18" rx="3" fill="${T.surface}" stroke="${T.ink}" stroke-width="1.5"/>`);
    }
    svg.setAttribute('viewBox', `0 0 ${W} ${Ht}`);
    svg.setAttribute('height', Ht);
    svg.innerHTML = out.join('');
    Object.assign(rc, { W, PAD, w, xa, xb, DOM0, DOMH });
    const shown=r || rc.bounds;
    if (document.activeElement !== $('range-lo')) $('range-lo').value = String(r ? shown[0] : X.round3(shown[0]));
    if (document.activeElement !== $('range-hi')) $('range-hi').value = String(r ? shown[1] : X.round3(shown[1]));
    $('range-all').disabled = !r;
  }

  // Parts by time: each histogram bucket's compilations averaged, part by part, and the buckets joined by a curve
  // through them that never overshoots, its shares then scaled to meet 100% again. A bucket of fewer than FEW
  // compilations joins the next until together they have FEW, so no curve runs through one compilation's mix; such
  // joined stretches, and empty ones between buckets, are veiled.
  const FEW = 5;
  function* bucketShares(rc) {
    const breakdown = yield* X.layout.breakdownSteps(), P = breakdown.nodes.length, NB = rc.NB;
    const at=rc.bin;
    const n = new Float64Array(NB), logs = new Float64Array(NB);
    const lows = new Float64Array(NB).fill(Infinity), highs = new Float64Array(NB);
    // With a what-if, each column's own time takes its factors, and each unit sits at the time it would take.
    const proj = X.proj(), units = rc.all.left.concat(rc.all.right);
    const bins = new Uint32Array(data.units.length);
    for (const i of units) {
      const u = data.units[i];
      const ms=proj ? X.totalMs(i,false) : u.ms, l=rc.log(ms), b=at(l);
      n[b]++;
      logs[b] += l;
      lows[b]=Math.min(lows[b],ms);highs[b]=Math.max(highs[b],ms);
      bins[i]=b;
    }
    const groups = [];
    let cur = null;
    for (let b = 0; b < NB; b++) {
      if (!n[b]) continue;
      if (!cur) cur = { b0: b, b1: b, n: 0, logs: 0, lo: Infinity, hi: 0, sum: new Map() };
      cur.b1 = b; cur.n += n[b]; cur.logs += logs[b];
      cur.lo = Math.min(cur.lo, lows[b]); cur.hi = Math.max(cur.hi, highs[b]);
      if (cur.n >= FEW) { groups.push(cur); cur = null; }
    }
    if (cur && groups.length) {
      const g = groups[groups.length - 1];
      g.b1 = cur.b1; g.n += cur.n; g.logs += cur.logs;
      g.lo = Math.min(g.lo, cur.lo); g.hi = Math.max(g.hi, cur.hi);
    } else if (cur) groups.push(cur);
    const groupOf = new Int32Array(NB).fill(-1);
    groups.forEach((g, k) => { for (let b = g.b0; b <= g.b1; b++) groupOf[b] = k; });
    // Accumulate straight into the final groups. A path seen in just one
    // unit needs one map entry, even for reports with millions of names.
    let work=0;
    for (const i of units) {
      const group = groups[groupOf[bins[i]]], row = breakdown.rows[i];
      let total = 0;
      for (const value of row.values()) total += value;
      if (total > 0) for (const [p,value] of row)
        group.sum.set(p,(group.sum.get(p) || 0) + value / total / group.n);
      if ((work+=1+row.size)>=8192) { work=0; yield; }
    }
    // Each group at the middle of its compilations' times.
    const xs = groups.map((g) => g.logs / g.n);
    const G = 240, grid = new Float64Array(G), wide = new Uint8Array(G), support = [];
    for (let j = 0; j < G; j++) {
      const x = rc.lo + (rc.hi - rc.lo) * j / (G - 1), g = groups[groupOf[at(x)]];
      grid[j] = x;
      wide[j] = !g || g.b1 > g.b0 ? 1 : 0;
      const edge = x < xs[0] ? groups[0] : x > xs[xs.length - 1] ? groups[groups.length - 1] : null;
      support.push(g ? {lo:g.lo, hi:g.hi, n:g.n} : edge ? {lo:edge.lo, hi:edge.hi, n:edge.n, edge:true} : null);
    }
    yield;
    const mean = X.partSeries(xs, groups.map(g => g.sum), grid, P);
    yield;
    return { grid, mean, wide, support, breakdown, value:rc.value };
  }
  // Label each band in its own branch of the layout. Keep the full partition for hover details.
  function* coarsen(dom,limit) {
    const {nodes, children, tops, none}=dom.breakdown,T=X.T;
    function under(root) {
      if (!children[root].length) return root;
      const ks=[root];
      for (let j=0; j<ks.length; j++) for (const k of children[ks[j]]) ks.push(k);
      return ks;
    }
    const nameOf=p=>p.other ? 'Other' : p.kind==='remainder' ? 'Other of '+nodes[p.node].label
      : p.kind==='own' ? nodes[p.node].label+': own time' : nodes[p.node].label;
    // Leaves are common and need only their numeric ID. Build the short
    // label list on hover, without allocating an object for every path.
    function describe(p,details) {
      if (p.components) {
        for (const child of p.components) describe(child,details);
      } else if (p.kind==='own') {
        details.push({label:nameOf(p),ks:p.node});
      } else if (!children[p.node].length) {
        details.push(p.node);
      } else {
        details.push({label:nodes[p.node].label+': own time',ks:p.node});
        for (const k of children[p.node])
          details.push(!children[k].length ? k : {label:nodes[k].label,ks:under(k)});
      }
    }
    const shown=(yield* X.partitionSteps(dom.mean,children,tops,none,limit)).filter(p=>!p.silent);
    const parts = shown.map((part) => {
      const hue=part.other ? null : X.layout.familyOf(nodes[part.node].id);
      const color=T.phasePalette[hue] || T.unowned;
      const fill=X.mix(color,T.surface,part.other ? .6 : .22);
      const path = [];
      if (!part.other) for (let k=part.node;k>=0 && path.length<4;k=nodes[k].parent) path.unshift(nodes[k].label);
      const details=[];
      describe(part,details);
      return {...part, label:nameOf(part), details, path, fill, stroke:color};
    });
    const series = parts.map(part => dom.mean.values(part.ks));
    const mean = Array.from(dom.grid, (_, j) => Float64Array.from(series, values => values[j]));
    return {...dom, mean, sourceMean:dom.mean, parts};
  }

  // The share of each part of compile time, stacked, against compile time, across the whole range: smooth bands with a
  // hairline of the card between them, each named once, at the right. Where a bucket has few compilations, or none,
  // the bands are lightly veiled.
  function dominanceSvg(rc, xOfL, y0, h, W) {
    const dom = rc.dom, parts = dom.parts, out = [], T = X.T, G = dom.grid.length;
    const mean = dom.mean;
    if (!mean.some((row) => row.some((v) => v > 0))) return out;
    const cum = mean.map((m) => { const row = [0]; for (let k = 0; k < parts.length; k++) row.push(row[k] + m[k]); return row; });
    rc.cum = { j0: 0, j1: G - 1, rows: cum };
    const yOf = (v) => y0 + v * h, xa = xOfL(dom.grid[0]), xb = xOfL(dom.grid[G - 1]);
    out.push(`<defs><clipPath id="dom-clip"><rect x="${n1(xa)}" y="${n1(y0)}" width="${n1(xb - xa)}" height="${n1(h)}" rx="6"/></clipPath></defs><g clip-path="url(#dom-clip)">`);
    for (let k = 0; k < parts.length; k++) {
      let top = '', bottom = '';
      for (let j = 0; j < G; j++) top += `${top ? 'L' : 'M'}${n1(xOfL(dom.grid[j]))} ${n1(yOf(cum[j][k]))}`;
      for (let j = G - 1; j >= 0; j--) bottom += `L${n1(xOfL(dom.grid[j]))} ${n1(yOf(cum[j][k + 1]))}`;
      out.push(`<path class="band" data-k="${k}" d="${top}${bottom}Z" fill="${parts[k].fill}" stroke="${T.surface}" stroke-width="1.2" stroke-linejoin="round"/>`);
    }
    // Few compilations: veiled.
    for (let j = 0; j < G;) {
      if (!dom.wide[j]) { j++; continue; }
      const a = j;
      while (j < G && dom.wide[j]) j++;
      // From halfway to the grid point before to halfway to the one after.
      const mid = (q) => (xOfL(dom.grid[clamp(q, 0, G - 1)]) + xOfL(dom.grid[clamp(q + 1, 0, G - 1)])) / 2;
      const x0 = mid(a - 1), x1 = mid(j - 1);
      out.push(`<rect class="sparse" x="${n1(x0)}" y="${n1(y0)}" width="${n1(Math.max(1, x1 - x0))}" height="${n1(h)}" fill="${T.surface}" fill-opacity="0.4"/>`);
    }
    out.push('</g>');
    // Names at the right, each level with its band's end, spread apart where bands are thin.
    const GAP = 12.5, at = parts.map((_, k) => ({ k, y: yOf((cum[G - 1][k] + cum[G - 1][k + 1]) / 2), ly: 0 }));
    // Pushed down to clear the one above, then back up from the bottom to stay inside the chart.
    at[0].ly = at[0].y;
    for (let q = 1; q < at.length; q++) at[q].ly = Math.max(at[q].y, at[q - 1].ly + GAP);
    at[at.length - 1].ly = Math.min(at[at.length - 1].ly, y0 + h - 4);
    for (let q = at.length - 2; q >= 0; q--) at[q].ly = Math.min(at[q].ly, at[q + 1].ly - GAP);
    for (const { k, y, ly } of at) {
      out.push(`<path d="M${n1(xb + 2)} ${n1(y)}C${n1(xb + 8)} ${n1(y)} ${n1(xb + 6)} ${n1(ly)} ${n1(xb + 12)} ${n1(ly)}" fill="none" stroke="${parts[k].stroke}" stroke-width="1.2"/>`);
      out.push(`<rect x="${n1(xb + 14)}" y="${n1(ly - 4)}" width="8" height="8" rx="2" fill="${parts[k].fill}"/>`);
      out.push(X.txt(xb + 26, ly, X.fitText(parts[k].label, 11, 400, W - xb - 30), { base: 'central', fill: T.ink, size: 11,
        extra: ` class="band-label" data-k="${k}" ` }));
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
      svg.querySelector(`path.band[data-k="${k}"]`)?.classList.add('on');
      svg.querySelector(`.band-label[data-k="${k}"]`)?.classList.add('on');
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
      const leaf = typeof item==='number';
      const value=dom.sourceMean.valueAt(leaf ? item : item.ks,j);
      if (!(value>1e-8)) continue;
      count++;
      sum+=value;
      if (details.length===limit && details[limit-1].value>=value) continue;
      let at=details.length;
      while (at && details[at-1].value<value) at--;
      details.splice(at,0,{label:leaf ? dom.breakdown.nodes[item].label : item.label, value});
      if (details.length>limit) details.pop();
    }
    const explanation = part.kind === 'own' ? 'Time not covered by child steps or dependency groups in this breakdown.'
      : part.kind === 'remainder' && !part.other ? 'Remaining contributions within this phase.'
      : part.other ? 'Small contributions from across the tree.' : 'Includes these recorded steps and own time.';
    const rows = details.map((d) => `<div class="part-detail"><span>${esc(d.label)}</span><b>${esc(X.fmtPct(d.value))}</b></div>`);
    if (count > limit) rows.push(`<div class="part-detail k"><span>${count - limit} smaller contributions</span><b>${esc(X.fmtPct(Math.max(0, sum-details.reduce((a, d) => a + d.value, 0))))}</b></div>`);
    return `<div class="t1">${esc(part.label)} · ${esc(X.fmtPct(dom.mean[j][k]))} of ${esc(X.UNIT)} time</div>`
      + `<div class="k">At ${esc(X.fmtMs(dom.value(dom.grid[j])))}${X.proj() ? ', if the what-if held' : ''}</div>`
      + `<div class="k">${esc(near)}</div>`
      + (part.path.length > 1 ? `<div class="part-path k">${esc(part.path.join(' › '))}</div>` : '')
      + `<div class="part-explanation">${esc(explanation)} Percentages are of ${esc(X.UNIT)} time.</div>${rows.join('')}`;
  }

  function wireCard() {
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
      if (!at) return;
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
      svg.style.cursor = at.x >= RC.PAD && at.x <= RC.PAD + RC.w ? 'ew-resize' : 'default';
      if (!drag) {
        if (RC?.cum && (at.x >= RC.PAD && at.x <= RC.PAD + RC.w || e.target.closest('.band-label')) && at.y >= RC.DOM0 && at.y <= RC.DOM0 + RC.DOMH) {
          const b = svg.getBoundingClientRect(), c = $('rangecard').getBoundingClientRect();
          cross.hidden = at.x < RC.PAD || at.x > RC.PAD + RC.w;
          cross.style.transform = `translateX(${Math.round(b.left - c.left + at.px)}px)`;
          cross.style.top = `${b.top - c.top + RC.DOM0 * b.width / RC.W}px`;
          cross.style.height = `${RC.DOMH * b.width / RC.W}px`;
          const dom = RC.dom, j = clamp(Math.round((at.l - RC.lo) / (RC.hi - RC.lo) * (dom.grid.length - 1)), 0, dom.grid.length - 1);
          const cum = RC.cum && j >= RC.cum.j0 && j <= RC.cum.j1 ? RC.cum.rows[j - RC.cum.j0] : null;
          if (cum) {
            const v = (at.y - RC.DOM0) / RC.DOMH;
            let k = 0;
            while (k < RC.dom.parts.length - 1 && cum[k + 1] <= v) k++;
            const label = e.target.closest('.band-label');
            if (label) k = Number(label.dataset.k);
            hoverBand(k);
            const s = $('stage').getBoundingClientRect();
            X.tipHtml(partExplanation(dom, k, j, 8), e.clientX - s.left, e.clientY - s.top);
          } else { hoverBand(-1); X.hideTip(); }
        } else { cross.hidden = true; hoverBand(-1); X.hideTip(); }
        return;
      }
      drag.moved = true;
      const v=RC.value(at.l);
      if (drag.which === 'a') drag.range[0] = Math.min(v, drag.range[1]);
      else if (drag.which === 'b') drag.range[1] = Math.max(v, drag.range[0]);
      else drag.range = [Math.min(drag.start,v),Math.max(drag.start,v)];
      renderCard();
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
    svg.addEventListener('dblclick', e => { const at=cardPointer(e); if(at && at.x>=RC.PAD && at.x<=RC.PAD+RC.w)setRange(null); });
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
    $('range-clear').addEventListener('click', () => setRange(null));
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
