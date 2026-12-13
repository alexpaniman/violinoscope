// The page: the control rows, the filters (the legend and the compile-time range), selection, what-if, finding a
// compilation by pasting its id, the keyboard sheet, and routing of the pointer and keys to the view on screen.
//
// Three things, each with one meaning everywhere. The filters choose which compilations every view shows. The time
// views share where in time they look (X.nav). The selected compilation is only ever highlighted, never shown
// alone; a filter that leaves it out clears it.
(function () {
  'use strict';
  const X = window.TX, S = X.S, data = X.data, meta = X.meta, R = X.R;
  const { $, esc, clamp, n1 } = X;

  // ---------------------------------------------------------------------------------------------------------
  // Small shared pieces: scheduling, the tooltip, where content starts.

  const pending = new Map();
  X.schedule = (fn) => {
    if (pending.has(fn)) return;
    pending.set(fn, requestAnimationFrame(() => { pending.delete(fn); fn(); }));
  };

  // The tooltip: lines of text, the first in bold, or markup of its own (tipHtml) for the compact ones.
  const TIP_LINES = '<div class="t1"></div><div class="k"></div><div></div><div class="k"></div><div class="k"></div>';
  let tipLines = null, tipHtml = '';
  X.tip = (lines, x, y) => {
    const tip = $('tip');
    if (tipHtml) { tip.innerHTML = TIP_LINES; tipHtml = ''; tipLines = null; }
    if (!tipLines) tipLines = [...tip.children];
    for (let k = 0; k < tipLines.length; k++) {
      const s = lines[k] || '';
      if (tipLines[k].textContent !== s) tipLines[k].textContent = s;
      tipLines[k].hidden = !s;
    }
    placeTip(x, y);
  };
  X.tipHtml = (html, x, y) => {
    const tip = $('tip');
    if (html !== tipHtml) { tip.innerHTML = html; tipHtml = html; tipLines = null; }
    placeTip(x, y);
  };
  function placeTip(x, y) {
    const tip = $('tip'), stage = $('stage');
    tip.hidden = false;
    const w = tip.offsetWidth, h = tip.offsetHeight;
    const left = x + 14 + w > stage.clientWidth - 8 ? x - 14 - w : x + 14, top = y + 14 + h > stage.clientHeight - 8 ? y - 14 - h : y + 14;
    tip.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
  };
  X.hideTip = () => { $('tip').hidden = true; };

  // The views start below the controls, and below the time strip in the views that have it.
  X.contentTop = () => {
    const controls = $('controls');
    return controls.offsetTop + controls.offsetHeight + 12 + X.nav.height();
  };

  // ---------------------------------------------------------------------------------------------------------
  // Rendering.

  X.render = (opts) => {
    X.tokens();
    renderLegend();
    renderChip();
    renderNameChip();
    X.nav.syncOrder();
    syncControls();
    X.nav.place();
    if (S.view === 'violins') X.violins.render(opts);
    else if (S.view === 'flame') X.flame.render(opts);
    else if (S.view === 'setup') X.setup.render();
    else if (S.view === 'phase-overview') X.phaseTable.render();
    else if (S.view === 'timeline') X.timeline.render();
    else X.spans.render();
    if (S.card !== null) X.panel.placeCard();
    if (X.edit.open) X.edit.renderList(false);
    if (!$('rangecard').hidden) { placeCard(); renderCard(); }
  };

  X.go = (tab, mode) => {
    // Keep the table route used by saved integrations and existing report scripts.
    if (tab === 'profile' && mode === 'table') tab='spans';
    if (tab === 'violins' && mode) S.phaseView = mode;
    if (tab === 'profile' && !mode) mode = S.compareFlame ? 'compare' : S.prof === 'compare' ? 'flame' : S.prof;
    if (tab === 'profile' && mode === 'compare' && !canCompare()) mode = 'flame';
    if (tab === 'profile' && ['callers', 'callees'].includes(mode)) {
      S.profileRoot = S.name || S.profileRoot;
      if (S.profileRoot === null) mode = 'flame';
    }
    if (mode && tab === 'timeline') S.tl = mode;
    if (mode && tab === 'profile') S.prof=mode;
    if (tab === 'profile') S.compareFlame = S.prof === 'compare';
    S.tab = tab;
    const flame = S.flame;
    if (tab === 'violins') S.view = S.phaseView === 'table' ? 'phase-overview' : 'violins';
    else if (tab === 'timeline' && S.tl === 'waterfall') S.view = 'timeline';
    else if (tab === 'timeline') { S.view = 'flame'; S.flame = 'time'; }
    else if (tab === 'profile') { S.view = 'flame'; S.flame = 'heavy'; }
    else if (tab === 'setup') S.view = 'setup';
    else S.view = 'spans';
    for (const id of ['violins', 'timeline', 'flame', 'spans','phase-overview','setup']) $(id).hidden = id !== S.view;
    if (S.view !== 'violins') X.violins.closeMenu();
    if (S.flame !== flame) X.flame.modeChanged();
    X.hideTip();
    if (S.view !== 'violins') X.panel.closeCard();
    X.render();
  };

  const canCompare = () => ['left', 'right'].every(side => Object.values(S.side).includes(side));

  function syncControls() {
    const press = (sel, on) => document.querySelectorAll(sel).forEach((b) => b.setAttribute('aria-pressed', String(on(b.dataset))));
    X.report.refresh();
    document.querySelector('[data-prof="compare"]').disabled = !canCompare();
    press('#phase-modes button', d => d.phaseView === S.phaseView);
    press('#statistics button', d => d.stat === S.stat);
    press('#views button', (d) => d.tab === S.tab);
    press('#modes button', (d) => d.mode === S.mode);
    $('v-stat').value = S.stat;
    $('v-scale').value = S.linear ? 'linear' : 'curved';
    press('#tl-modes button', (d) => d.tl === S.tl);
    press('[data-timeline]', d => d.timeline === S.timeline);
    press('[data-slab-color]', d => d.slabColor === S.slabColors[S.tab]);
    press('#prof-modes button', (d) => d.prof === S.prof);
    for (const mode of ['callers', 'callees']) document.querySelector(`#prof-modes [data-prof="${mode}"]`).hidden = S.name === null && S.profileRoot === null;
    press('#table-modes button', (d) => (d.tree === 'true') === S.tableTree);
    $('v-scale').options[0].textContent = S.mode !== 'ms' ? 'Square root' : 'Log';
    document.querySelectorAll('[data-for]').forEach((el) => { el.hidden = el.dataset.for !== S.tab || (!!el.dataset.forPhase && el.dataset.forPhase !== S.phaseView); });
    $('time-arrangement').hidden = S.tab !== 'timeline' || !!X.meta.sampled_cpu;
    $('timeline-order').hidden = S.tab !== 'timeline' && (S.tab !== 'profile' || S.prof === 'compare');
    const options = S.tab === 'profile' ? 'Flame graph options' : 'Timeline options';
    const summary = $('timeline-order').querySelector('summary');
    summary.title = options;
    summary.setAttribute('aria-label',options);
    if ($('timeline-order').hidden) $('timeline-order').open=false;
  }

  // The span picked, wherever it was picked: shown in every tab, as a selected compilation is.
  function renderNameChip() {
    $('name-chip').hidden = S.name === null;
    if (S.name === null) return;
    const html = `<i class="span-glyph"></i><b>${esc(S.name)}</b>`;
    if ($('name-text').innerHTML !== html) $('name-text').innerHTML = html;
    $('name-text').title = `${S.name}: picked, and marked in the table, the flame graph and the Timeline; click for its callers and callees`;
  }

  // ---------------------------------------------------------------------------------------------------------
  // Selection and what-if.

  // Selecting highlights a compilation everywhere and shows its stretch in the time views, unless it was picked in
  // one (keepWindow); clearing keeps the stretch.
  X.select = (unit, opts) => {
    if (unit === S.sel) return;
    S.sel = unit;
    const show = () => { if (S.sel === unit && unit !== null && !(opts && opts.keepWindow)) X.nav.showUnit(unit); };
    if (unit !== null && !X.hasSpans(unit)) X.loadChunk(data.units[unit].k).then(show, () => {}); else show();
    X.panel.render();
    X.violins.drawHover();
    X.flame.selectionChanged(opts && opts.keepWindow);
    X.spans.invalidate();
    if (S.view === 'spans') X.spans.render();
    if (S.view === 'phase-overview') X.phaseTable.render();
    X.timeline.selectionChanged(opts && opts.keepWindow);
    X.nav.draw();
    if (!$('rangecard').hidden) renderCard();
  };
  // A selection the filters leave out is cleared.
  X.dropHiddenSelection = () => {
    if (S.sel === null) return;
    const u = data.units[S.sel];
    if (!X.included(u.g) || (S.range && (u.ms < S.range[0] || u.ms > S.range[1]))) X.select(null);
  };

  // What is changed, so it is plain the page is showing a what-if; the dashed outlines show the projected values. A factor on a
  // hidden violin keeps its factor and its effect.
  function renderWhatif() {
    const changed = [...S.factors].filter(([k, v]) => v !== 1 && X.layout.scenarioActive(new Map([[k,v]])));
    $('whatif-chip').hidden = !changed.length;
    const named = changed.map(([id, v]) => `${X.layout.label(id)} ${X.fmtFactor(v)}`);
    $('whatif-text').innerHTML = `What if: <b>${changed.length === 1 ? esc(named[0]) : `${changed.length} violins`}</b>`;
    $('whatif-text').title = `What if: ${named.join(', ')}\nSolid: measured. Dashed: what-if.`;
  }
  X.setFactor = (id, f) => {
    X.layout.setFactor(id,f);
    renderWhatif();
  };

  // ---------------------------------------------------------------------------------------------------------
  // Keep each dataset control in manifest order, including disabled datasets.

  X.glyph = (kind, color, title) => {
    const t = title ? `<title>${esc(title)}</title>` : '';
    const svg = (inner) => `<svg width="12" height="12" viewBox="0 0 12 12"${title ? ' role="img"' : ' aria-hidden="true"'}>${t}${inner}</svg>`;
    if (kind === 'left') return svg(`<path d="M6 1.5A4.5 4.5 0 0 0 6 10.5Z" fill="${color}"/><path d="M6 1.5A4.5 4.5 0 0 1 6 10.5" fill="none" stroke="${color}" stroke-opacity="0.35"/>`);
    if (kind === 'right') return svg(`<path d="M6 1.5A4.5 4.5 0 0 1 6 10.5Z" fill="${color}"/><path d="M6 1.5A4.5 4.5 0 0 0 6 10.5" fill="none" stroke="${color}" stroke-opacity="0.35"/>`);
    if (kind === 'leftOutlines' || kind === 'rightOutlines') return svg(`<path d="M6 1.5A4.5 4.5 0 0 ${kind === 'leftOutlines' ? 0 : 1} 6 10.5" fill="none" stroke="${color}" stroke-width="1.6"/>`);
    if (kind === 'ghost') return svg(`<circle cx="6" cy="6" r="4.5" fill="none" stroke="${color}" stroke-dasharray="2 2"/>`);
    if (kind === 'off') return svg(`<circle cx="6" cy="6" r="4" fill="none" stroke="${color}" stroke-width="1.2" stroke-dasharray="1.5 1.5"/>`);
    return svg(`<path d="M6 1.6L10.4 6L6 10.4L1.6 6Z" fill="none" stroke="${color}" stroke-width="1.5" stroke-linejoin="round"/>`);
  };
  const glyph = X.glyph;
  // The runs a group's compilations come from, for its tooltip.
  let runsOf = null;
  function runsTitle(g) {
    if (!runsOf) {
      runsOf = new Map();
      data.units.forEach((u, i) => { if (!runsOf.has(u.g)) runsOf.set(u.g, new Set()); runsOf.get(u.g).add(X.runOf(i)); });
    }
    const runs = [...(runsOf.get(g) || [])].sort((a, b) => a - b).map(X.runTitle);
    return runs.length === 1 ? `Run: ${runs[0]}` : `Runs:\n${runs.join('\n')}`;
  }

  const datasetRows = new Map();
  let lastSummary;
  function renderLegend() {
    X.setup.status();
    const counts = new Map(), range = S.range, active = [];
    for (const u of data.units) if (!range || (u.ms >= range[0] && u.ms <= range[1]))
      counts.set(u.g, (counts.get(u.g) || 0) + 1);
    for (const {id} of X.report.groups()) {
      const role = S.side[id], name = X.groupName(id), count = X.fmtInt(counts.get(id) || 0);
      const excluded = (S.tab==='setup' || (S.tab==='profile' && S.prof==='compare')) && !['left','right','off'].includes(role);
      const color = role === 'off' ? X.T.faint : X.T[X.sideKey(id)];
      const symbol = glyph(role,color), title = name+' · '+X.report.roles[role]+'\n'+runsTitle(id);
      let row=datasetRows.get(id);
      if (!row) {
        row=document.createElement('div');
        row.className='dataset-role';
        row.dataset.g=id;
        row.setAttribute('role','radiogroup');
        row.setAttribute('aria-label',name);
        const choices=Object.entries(X.report.roles).map(([value,label]) =>
          `<label class="dataset-choice" title="${esc(label)}"><input type="radio" name="dataset-role:${esc(id)}" value="${value}" aria-label="${esc(label)}">${glyph(value,'currentColor')}</label>`);
        row.innerHTML=`<span class="name">${esc(name)}</span><span class="n"></span><div class="role-options">${choices.join('')}</div>`;
        $('dataset-roles').appendChild(row);
        datasetRows.set(id,row);
      }
      row.title=excluded ? title+' · Excluded from comparison' : title;
      row.classList.toggle('compare-excluded',excluded);
      if (row.dataset.symbol!==role+color) {
        row.querySelector(`input[value="${role}"]`).checked=true;
        row.style.setProperty('--role-color',color);
        row.dataset.symbol=role+color;
      }
      row.querySelector('.n').textContent=count;
      if (role!=='off') active.push('<span class="active-dataset'+(excluded?' compare-excluded':'')+'" title="'+esc(row.title)+'">'+
        symbol+'<span>'+esc(name)+'</span><span class="n">'+count+'</span></span>');
    }
    const summary=active.join('') || 'No active datasets';
    if (lastSummary!==summary) { $('active-datasets').innerHTML=summary; lastSummary=summary; }
  }

  // ---------------------------------------------------------------------------------------------------------
  // Unit time: a histogram with a range on it, and under it which parts of the first tree take the time at each unit
  // time.

  let RC = null, drag = null;
  function rangeDomain() {
    const key = JSON.stringify(S.side);
    if (RC && RC.key === key) return RC;
    const all = X.unitsInView(false), units = all.left.concat(all.right);
    for (const list of [...all.markers.values(), ...all.outlines.values()]) for (const i of list) units.push(i);
    let lo = Infinity, hi = -Infinity;
    for (const i of units) { const v = Math.log10(Math.max(data.units[i].ms, 1e-3)); lo = Math.min(lo, v); hi = Math.max(hi, v); }
    if (!units.length) { lo = 0; hi = 3; }
    lo -= 0.03; hi += 0.03;
    const NB = 64, counts = new Float64Array(NB);
    for (const i of units) counts[clamp(Math.floor((Math.log10(Math.max(data.units[i].ms, 1e-3)) - lo) / (hi - lo) * NB), 0, NB - 1)]++;
    RC = { key, lo, hi, counts, NB, all, dom: null, domSvg: null };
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
    card.style.top = `${chip.bottom - stage.top + 6}px`;
  }
  function toggleRange(open) {
    $('rangecard').hidden = !open;
    $('range-chip').setAttribute('aria-expanded', String(open));
    if (open) { placeCard(); renderCard(); placeCard(); }
  }

  const cardSize={width:null, extraHeight:0};
  function renderCard() {
    const rc = rangeDomain(), card = $('rangecard'), svg = $('range-svg'), T = X.T;
    if (!X.layout.ready) { svg.innerHTML = ''; return; }
    const W=svg.clientWidth || card.clientWidth-24, PAD=7;
    const labels=clamp(W*.32,105,310), w=Math.max(1,W-2*PAD-labels), END=PAD+w;
    const xOfL=l=>PAD+(l-rc.lo)/(rc.hi-rc.lo)*w;
    const HIST=30,RUG0=34,RUG1=41,DOM0=RUG1+8;
    const room=Math.max(100,innerHeight-card.getBoundingClientRect().top-135);
    const DOMH=clamp(184+(W-400)*.15+cardSize.extraHeight,90,room);
    const limit=Math.max(2,Math.floor(Math.min(DOMH/14,W/34)));
    const scenario=X.scenarioKey();
    if (!rc.source || rc.scenario!==scenario) {
      rc.source=bucketShares(rc);rc.scenario=scenario;rc.dom=null;
    }
    if (!rc.dom || rc.limit!==limit) {
      rc.dom=coarsen(rc.source,limit);rc.limit=limit;rc.domSvg=null;
    }
    const AXY = DOM0 + DOMH + 13, Ht = AXY + 4;
    const out = [];
    const r = drag ? drag.range : S.range;
    const xa = xOfL(clamp(r ? Math.log10(r[0]) : rc.lo, rc.lo, rc.hi)), xb = xOfL(clamp(r ? Math.log10(r[1]) : rc.hi, rc.lo, rc.hi));
    const peak = Math.log1p(Math.max(...rc.counts));
    let inside = '', outside = '';
    for (let b = 0; b < rc.NB; b++) {
      if (!rc.counts[b]) continue;
      const h = Math.max(1.5, Math.log1p(rc.counts[b]) / peak * HIST), x0 = PAD + b / rc.NB * w, bw = w / rc.NB;
      const d = `M${n1(x0 + 0.5)} ${n1(HIST)}v${n1(-h)}h${n1(Math.max(1, bw - 1))}v${n1(h)}Z`;
      if (x0 + bw / 2 >= xa && x0 + bw / 2 <= xb) inside += d; else outside += d;
    }
    out.push(`<path d="${outside}" fill="${T.faint}" fill-opacity="0.45"/><path d="${inside}" fill="${T.ink}" fill-opacity="0.7"/>`);
    // With a what-if, its compile times as an outline over the measured ones, on the same buckets.
    if (X.proj()) {
      const proj = new Float64Array(rc.NB);
      for (const i of rc.all.left.concat(rc.all.right, ...rc.all.markers.values(), ...rc.all.outlines.values())) {
        proj[clamp(Math.floor((Math.log10(Math.max(X.totalMs(i, false), 1e-3)) - rc.lo) / (rc.hi - rc.lo) * rc.NB), 0, rc.NB - 1)]++;
      }
      const top = Math.max(peak, Math.log1p(Math.max(...proj)));
      let d = `M${n1(PAD)} ${HIST}`;
      for (let b = 0; b < rc.NB; b++) {
        const y = proj[b] ? HIST - Math.max(1.5, Math.log1p(proj[b]) / top * HIST) : HIST;
        d += `V${n1(y)}H${n1(PAD + (b + 1) / rc.NB * w)}`;
      }
      out.push(`<path d="${d}V${HIST}" fill="none" stroke="${T.m3}" stroke-width="1.5" stroke-linejoin="round"><title>${esc(X.UNIT)} times if the what-if held</title></path>`);
    }
    let rug = '';
    for (const i of rc.all.right) rug += `M${n1(xOfL(Math.log10(Math.max(data.units[i].ms, 1e-3))))} ${RUG0}V${RUG1}`;
    if (rug) out.push(`<path d="${rug}" stroke="${T.right}" stroke-opacity="0.8"/>`);
    for (const [g, units] of rc.all.markers) for (const i of units) {
      out.push(`<circle cx="${n1(xOfL(Math.log10(Math.max(data.units[i].ms, 1e-3))))}" cy="${(RUG0 + RUG1) / 2}" r="3" fill="${T.surface}" stroke="${T[X.sideKey(g)]}" stroke-width="1.5"/>`);
    }
    if (S.sel !== null) out.push(`<path d="M${n1(xOfL(Math.log10(Math.max(data.units[S.sel].ms, 1e-3))))} 0V${RUG1}" stroke="${T.sel}" stroke-width="2"/>`);
    const domKey = `${W}|${DOMH}|${T.scheme}`;
    if (!rc.domSvg || rc.domSvg.key !== domKey) rc.domSvg = { key: domKey, svg: dominanceSvg(rc, xOfL, DOM0, DOMH, W).join('') };
    out.push(rc.domSvg.svg);
    for (let e = Math.ceil(rc.lo); e <= Math.floor(rc.hi); e++) {
      out.push(`<path d="M${n1(xOfL(e))} ${n1(AXY - 11)}v3" stroke="${T.line}"/>`);
      out.push(X.txt(xOfL(e), AXY, X.decade(10 ** e), { anchor: 'middle', fill: T.muted, size: 10.5, tabular: true }));
    }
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
    Object.assign(rc, { W, PAD, w, xOfL, DOM0, DOMH });
    const shown = r || [10 ** rc.lo, 10 ** rc.hi];
    if (document.activeElement !== $('range-lo')) $('range-lo').value = String(r ? shown[0] : X.round3(shown[0]));
    if (document.activeElement !== $('range-hi')) $('range-hi').value = String(r ? shown[1] : X.round3(shown[1]));
    $('range-all').disabled = !r;
  }

  // Parts by time: each histogram bucket's compilations averaged, part by part, and the buckets joined by a curve
  // through them that never overshoots, its shares then scaled to meet 100% again. A bucket of fewer than FEW
  // compilations joins the next until together they have FEW, so no curve runs through one compilation's mix; such
  // joined stretches, and empty ones between buckets, are veiled.
  const FEW = 5;
  function bucketShares(rc) {
    const breakdown = X.layout.breakdown(), P = breakdown.nodes.length, NB = rc.NB;
    const at = (l) => clamp(Math.floor((l - rc.lo) / (rc.hi - rc.lo) * NB), 0, NB - 1);
    const sum = Array.from({ length: NB }, () => new Map()), n = new Float64Array(NB), logs = new Float64Array(NB);
    const lows = new Float64Array(NB).fill(Infinity), highs = new Float64Array(NB);
    // With a what-if, each column's own time takes its factors, and each unit sits at the time it would take.
    const proj = X.proj();
    for (const i of rc.all.left.concat(rc.all.right)) {
      const u = data.units[i], row = breakdown.rows[i];
      let total = 0;
      for (const value of row.values()) total += value;
      const l = Math.log10(Math.max(proj ? X.totalMs(i, false) : u.ms, 1e-3)), b = at(l);
      n[b]++;
      logs[b] += l;
      lows[b] = Math.min(lows[b], 10 ** l); highs[b] = Math.max(highs[b], 10 ** l);
      if (total > 0) for (const [p,value] of row) sum[b].set(p,(sum[b].get(p)||0)+value/total);
    }
    const groups = [];
    let cur = null;
    for (let b = 0; b < NB; b++) {
      if (!n[b]) continue;
      if (!cur) cur = { b0: b, b1: b, n: 0, logs: 0, lo: Infinity, hi: 0, sum: new Map() };
      cur.b1 = b; cur.n += n[b]; cur.logs += logs[b];
      cur.lo = Math.min(cur.lo, lows[b]); cur.hi = Math.max(cur.hi, highs[b]);
      for (const [p,value] of sum[b]) cur.sum.set(p,(cur.sum.get(p)||0)+value);
      if (cur.n >= FEW) { groups.push(cur); cur = null; }
    }
    if (cur && groups.length) {
      const g = groups[groups.length - 1];
      g.b1 = cur.b1; g.n += cur.n; g.logs += cur.logs;
      g.lo = Math.min(g.lo, cur.lo); g.hi = Math.max(g.hi, cur.hi);
      for (const [p,value] of cur.sum) g.sum.set(p,(g.sum.get(p)||0)+value);
    } else if (cur) groups.push(cur);
    const groupOf = new Int32Array(NB).fill(-1);
    groups.forEach((g, k) => { for (let b = g.b0; b <= g.b1; b++) groupOf[b] = k; });
    // Each group at the middle of its compilations' times.
    const xs = groups.map((g) => g.logs / g.n);
    const G = 240, grid = new Float64Array(G), neff = new Float64Array(G), wide = new Uint8Array(G), support = [];
    for (let j = 0; j < G; j++) {
      const x = rc.lo + (rc.hi - rc.lo) * j / (G - 1), g = groups[groupOf[at(x)]];
      grid[j] = x;
      neff[j] = g ? g.n : 0;
      wide[j] = !g || g.b1 > g.b0 ? 1 : 0;
      const edge = x < xs[0] ? groups[0] : x > xs[xs.length - 1] ? groups[groups.length - 1] : null;
      support.push(g ? {lo:g.lo, hi:g.hi, n:g.n} : edge ? {lo:edge.lo, hi:edge.hi, n:edge.n, edge:true} : null);
    }
    const mean = X.partSeries(xs, groups.map(g => new Map([...g.sum].map(([p, value]) => [p, value / g.n]))), grid, P);
    return { grid, mean, neff, wide, support, breakdown };
  }
  // Label each band in its own branch of the layout. Keep the full partition for hover details.
  function coarsen(dom,limit) {
    const {nodes, children, tops, none}=dom.breakdown,T=X.T;
    const under=k=>[k,...children[k].flatMap(under)];
    const nameOf=p=>p.other ? 'Other' : p.kind==='remainder' ? 'Other of '+nodes[p.node].label
      : p.kind==='own' ? nodes[p.node].label+': own time' : nodes[p.node].label;
    const detailOf=p=>{
      if(p.components)return p.components.flatMap(detailOf);
      if(p.kind==='own' || !children[p.node].length)return [{label:nameOf(p),ks:p.ks}];
      return [{label:nodes[p.node].label+': own time',ks:[p.node]},
        ...children[p.node].map(k=>({label:nodes[k].label,ks:under(k)}))];
    };
    const shown=X.coarsenParts(dom.mean,children,tops,none,limit).filter(p=>!p.silent);
    const parts = shown.map((part) => {
      const hue=part.other ? null : X.layout.familyOf(nodes[part.node].id);
      const color=T.phasePalette[hue] || T.unowned;
      const fill=X.mix(color,T.surface,part.other ? .6 : .22);
      const path = [];
      if (!part.other) for (let k = part.node; k >= 0; k = nodes[k].parent) path.unshift(nodes[k].label);
      return {...part, label:nameOf(part), details:detailOf(part), path, fill, stroke:color};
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
    const GAP = 12.5, at = parts.map((p, k) => ({ k, y: yOf((cum[G - 1][k] + cum[G - 1][k + 1]) / 2), ly: 0 }));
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

  function partExplanation(dom, k, j, limit = Infinity) {
    const part = dom.parts[k], support = dom.support[j];
    const near = support ? `${X.nUnits(support.n)}, ${X.fmtMs(support.lo)}–${X.fmtMs(support.hi)}${support.edge ? ' · nearest average' : ''}`
      : 'No units here · interpolated between neighbouring averages';
    const details = part.details.map((d) => ({label:d.label, value:dom.sourceMean.values(d.ks)[j]}))
      .filter((d) => d.value > 1e-8).sort((a, b) => b.value - a.value);
    const explanation = part.kind === 'own' ? 'Time not covered by child steps or dependency groups in this breakdown.'
      : part.kind === 'remainder' && !part.other ? 'Remaining contributions within this phase.'
      : part.other ? 'Small contributions from across the tree.' : 'Includes these recorded steps and own time.';
    const rows = details.slice(0, limit).map((d) => `<div class="part-detail"><span>${esc(d.label)}</span><b>${esc(X.fmtPct(d.value))}</b></div>`);
    if (details.length > limit) rows.push(`<div class="part-detail k"><span>${details.length - limit} smaller contributions</span><b>${esc(X.fmtPct(details.slice(limit).reduce((a, d) => a + d.value, 0)))}</b></div>`);
    return `<div class="t1">${esc(part.label)} · ${esc(X.fmtPct(dom.mean[j][k]))} of ${esc(X.UNIT)} time</div>`
      + `<div class="k">At ${esc(X.fmtMs(10 ** dom.grid[j]))}${X.proj() ? ', if the what-if held' : ''}</div>`
      + `<div class="k">${esc(near)}</div>`
      + (part.path.length > 1 ? `<div class="part-path k">${esc(part.path.slice(-4).join(' › '))}</div>` : '')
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
      const at = cardPointer(e);
      if (!at || at.x < RC.PAD || at.x > RC.PAD + RC.w) return;
      const rc = RC, r = S.range || [10 ** rc.lo, 10 ** rc.hi];
      const xa = rc.xOfL(clamp(Math.log10(r[0]),rc.lo,rc.hi)), xb = rc.xOfL(clamp(Math.log10(r[1]),rc.lo,rc.hi));
      drag = { which: Math.abs(at.x - xa) <= 9 ? 'a' : Math.abs(at.x - xb) <= 9 ? 'b' : 'new', start: at.l, moved: false, range: r.slice(),
        part: e.target.closest('[data-k]') ? Number(e.target.closest('[data-k]').dataset.k) : -1 };
      svg.setPointerCapture(e.pointerId);
      X.hideTip();
      cross.hidden = true;
    });
    svg.addEventListener('pointermove', (e) => {
      // The stage's violin hover handler clears its tooltip; do that before showing this card's explanation.
      if (S.view === 'violins') X.violins.leave(e);
      e.stopPropagation();
      const at = cardPointer(e);
      if (!at) return;
      svg.style.cursor = at.x >= RC.PAD && at.x <= RC.PAD + RC.w ? 'ew-resize' : 'default';
      if (!drag) {
        if (RC && (at.x >= RC.PAD && at.x <= RC.PAD + RC.w || e.target.closest('.band-label')) && at.y >= RC.DOM0 && at.y <= RC.DOM0 + RC.DOMH) {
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
      const v = 10 ** at.l;
      if (drag.which === 'a') drag.range[0] = Math.min(v, drag.range[1]);
      else if (drag.which === 'b') drag.range[1] = Math.max(v, drag.range[0]);
      else drag.range = [10 ** Math.min(drag.start, at.l), 10 ** Math.max(drag.start, at.l)];
      renderCard();
    });
    svg.addEventListener('pointerup', () => {
      if (!drag) return;
      const d = drag;
      drag = null;
      if (d.moved) setRange(d.range);
      else renderCard();
    });
    svg.addEventListener('pointerleave', () => { cross.hidden = true; hoverBand(-1); if (!drag) X.hideTip(); });
    svg.addEventListener('dblclick', e => { const at=cardPointer(e); if(at && at.x>=RC.PAD && at.x<=RC.PAD+RC.w)setRange(null); });
    for (const [id, k] of [['range-lo', 0], ['range-hi', 1]]) {
      $(id).addEventListener('change', () => {
        const v = parseFloat($(id).value.replace(',', '.'));
        if (!Number.isFinite(v) || v < 0) { renderCard(); return; }
        const r = (S.range || [10 ** RC.lo, 10 ** RC.hi]).slice();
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
    if (r && RC && r[0] <= 10 ** RC.lo * 1.0001 && r[1] >= 10 ** RC.hi * 0.9999) r = null;
    changeView({range:r});
  }
  X.setRange = setRange;

  // ---------------------------------------------------------------------------------------------------------
  // Finding a compilation by pasting its trace id or fingerprint, a short message, and the keyboard sheet.

  X.toast = (text) => {
    const t = $('toast');
    t.textContent = text;
    t.hidden = false;
    clearTimeout(t.timer);
    t.timer = setTimeout(() => { t.hidden = true; }, 2600);
  };

  // A trace id or a query fingerprint pasted anywhere outside a field selects its compilation.
  function pasted(text) {
    const q = text.trim().toLowerCase();
    if (q.length < 6 || /\s/.test(q)) return false;
    const i = data.units.findIndex((u) => (u.t && u.t.toLowerCase() === q) || (u.fp && u.fp.toLowerCase().startsWith(q)));
    if (i < 0) { X.toast(`No ${X.UNIT} span has that trace id or fingerprint`); return true; }
    const u = data.units[i];
    if (!X.included(u.g) || (S.range && (u.ms < S.range[0] || u.ms > S.range[1]))) { X.toast(`${u.l} is left out by the filters`); return true; }
    X.select(i);
    return true;
  }

  function keysHtml() {
    const failed = (data.failures || []).length;
    const k = (...keys) => keys.map((x) => `<kbd>${x}</kbd>`).join(' ');
    const rows = [
      [k('1', '2'), 'Phases: share of time or milliseconds'], [k('L'), 'Phases: linear scale or not'],
      [`Pinch, ${k('Ctrl')}+wheel`, 'Zoom: Phases, Timeline and flame graph'], ['Drag, wheel', 'Phases zoomed in: pan'],
      [k('Esc'), 'Timeline: back to where it was before the last jump in'],
      [`${k('W')} ${k('S')} · ${k('A')} ${k('D')}`, 'Flame chart and flame graph: zoom · pan'],
      [k('F'), 'All of it again; or double-click empty space'], ['Double-click', 'A span: fit it'],
      [`${k('Shift')}+click names`, 'Phases: pick violins to move, group or delete'], [k('Delete'), 'Phases: remove the violins picked'],
      ['Drag a name', 'Phases: onto another violin, merge them; to the edge of a sibling, move it'],
      ['Double-click a name', 'Phases: rename it'],
      ['Paste', `A trace id or fingerprint: select its ${esc(X.UNIT)} span`], [k('Esc'), 'Close, then clear the selection'], [k('?'), 'This sheet'],
    ];
    const runs = X.RUNS.map((r, j) => `<tr><td>${X.fmtInt(r.units)}</td><td>${esc(X.runTitle(j))}</td></tr>`).join('');
    return `<h3>${esc(meta.title || X.UNIT)}</h3><table>${rows.map(([a, b]) => `<tr><td>${a}</td><td>${b}</td></tr>`).join('')}</table>`
      + `<h4>Runs, in the order the time views show them</h4><table class="runs">${runs}</table>`
      + `<p>${esc(X.nUnits(data.units.length))}, built ${esc(meta.generated || '')}${failed ? `; ${X.fmtInt(failed)} more failed and are left out` : ''}.</p>`;
  }
  function toggleKeys(open) {
    const pop = $('keys');
    if (open) pop.innerHTML = keysHtml();
    pop.hidden = !open;
  }

  // ---------------------------------------------------------------------------------------------------------
  // Wiring.

  function changeView(settings) {
    Object.assign(S,settings);
    if ('range' in settings) { X.dropHiddenSelection(); X.spans.invalidate(); }
    X.layouts.saveView();
    X.render();
  }

  function wire() {
    X.on('history', (event) => {
      const labels = {merge:'Merged violins', transfer:'Moved violin', hide:'Hidden violin', remove:'Removed violins', exclude:'Updated membership', include:'Updated membership', leave:'Updated membership', ungroup:'Split violin'};
      if (!event.edit || !X.layout.canUndo || !labels[event.action]) return;
      X.toast(labels[event.action]);
    });
    document.querySelectorAll('#views button').forEach((b) => b.addEventListener('click', () => X.go(b.dataset.tab)));
    document.querySelectorAll('#modes button').forEach((b) => b.addEventListener('click', () => { changeView({mode:b.dataset.mode}); }));
    document.querySelectorAll('#phase-modes button').forEach(b => b.addEventListener('click', () => X.go('violins', b.dataset.phaseView)));
    document.querySelectorAll('#statistics button').forEach(b => b.addEventListener('click', () => { changeView({stat:b.dataset.stat}); }));
    $('v-stat').addEventListener('change', e => { changeView({stat:e.target.value}); });
    $('v-scale').addEventListener('change', e => { changeView({linear:e.target.value === 'linear'}); });
    document.querySelectorAll('#tl-modes button').forEach((b) => b.addEventListener('click', () => X.go('timeline', b.dataset.tl)));
    const orderMenu=$('timeline-order');
    orderMenu.querySelectorAll('button').forEach(b=>b.addEventListener('click',()=>{
      if (b.dataset.timeline) X.nav.arrange(b.dataset.timeline);
      else {
        S.slabColors[S.tab] = b.dataset.slabColor;
        X.render();
      }
      orderMenu.open=false; orderMenu.querySelector('summary').focus();
    }));
    orderMenu.addEventListener('keydown',e=>{
      if (e.key==='Escape' && orderMenu.open) {
        e.stopPropagation(); orderMenu.open=false; orderMenu.querySelector('summary').focus();
      }
    });
    document.querySelectorAll('#prof-modes button').forEach((b) => b.addEventListener('click', () => X.go('profile', b.dataset.prof)));
    document.querySelectorAll('#table-modes button').forEach((b) => b.addEventListener('click', () => { S.tableTree = b.dataset.tree === 'true'; X.spans.invalidate(); X.render(); }));
    $('name-text').addEventListener('click', () => X.go('profile', 'callers'));
    $('name-clear').addEventListener('click', () => X.spans.pick(null));
    X.on('name', () => {renderNameChip();syncControls();});

    const stage = $('stage');
    // By the path the event took, as its target may be gone by now: a card redrawn by its own click.
    const OWN = '.plot-select, #v-scroll, #controls, #layout-menu, #dataset-menu, #overview, #rangecard, #tip, #card-pop, #spans, #timeline, #phase-overview, #setup, #keys, #toast, #v-add, #v-merge, #v-hide, #v-actions, .name-edit';
    const own = (e) => e.composedPath().some((el) => el.matches && el.matches(OWN));
    const at = (e) => { const b = stage.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top]; };
    stage.addEventListener('pointermove', (e) => {
      if (own(e)) { if (S.view === 'violins') X.violins.leave(e); return; }
      const [px, py] = at(e);
      if (S.view === 'violins') X.violins.move(e, px, py);
      else if (S.view === 'flame') X.flame.move(e, px, py);
    });
    stage.addEventListener('pointerleave', () => { if (S.view === 'violins') X.violins.leave(); else X.hideTip(); });
    stage.addEventListener('pointerdown', (e) => {
      if (own(e) || e.button !== 0) return;
      const [px, py] = at(e);
      if (S.view === 'flame') { stage.setPointerCapture(e.pointerId); X.flame.down(e, px, py); }
      if (S.view === 'violins' && X.violins.down(e, px, py)) stage.setPointerCapture(e.pointerId);
    });
    stage.addEventListener('pointerup', (e) => {
      if (S.view === 'violins') X.violins.up();
      if (own(e) && S.view !== 'flame') return;
      const [px, py] = at(e);
      if (S.view === 'flame') X.flame.up(e, px, py);
    });
    stage.addEventListener('click', (e) => {
      if (own(e)) return;
      const [px, py] = at(e);
      if (S.view === 'violins') X.violins.click(e, px, py);
    });
    stage.addEventListener('dblclick', (e) => {
      if (own(e)) return;
      const [px, py] = at(e);
      if (S.view === 'flame') X.flame.dbl(e, px, py);
      else if (S.view === 'violins') X.violins.dbl(e, px, py);
    });
    stage.addEventListener('wheel', (e) => {
      if (own(e)) return;
      const [px, py] = at(e);
      if ((S.view === 'flame' && X.flame.wheel(e, px)) || (S.view === 'violins' && X.violins.wheel(e, px, py))) e.preventDefault();
    }, { passive: false });

    $('dataset-roles').addEventListener('change', e => {
      const control = e.target.closest('input[type=radio]');
      if (!control) return;
      S.side[control.closest('.dataset-role').dataset.g] = control.value;
      const sides = Object.values(S.side);
      if (!sides.includes('left') || !sides.includes('right')) S.compareFlame = false;
      X.report.changed();
    });
    document.addEventListener('pointerdown', (e) => {
      if (!e.target.closest('#timeline-order')) orderMenu.open=false;
      if (!$('keys').hidden && !e.target.closest('#keys')) toggleKeys(false);
      if (!$('rangecard').hidden && !e.target.closest('#rangecard') && !e.target.closest('#range-chip')) toggleRange(false);
      if (S.card !== null && !e.target.closest('#card-pop, #v-add') && !e.target.closest('[data-col]')) X.panel.closeCard();
      if (!e.target.closest('#v-factor-menu, [data-pill]')) X.violins.closeMenu();
      if (!e.target.closest('#v-add, [data-add], [data-made-add], [data-hidden-items]')) X.edit.closeAdd();
    });
    $('whatif-clear').addEventListener('click', () => { X.layout.clearFactors();renderWhatif(); });
    document.addEventListener('paste', (e) => {
      if (e.target.closest && e.target.closest('input, textarea')) return;
      if (pasted((e.clipboardData || window.clipboardData).getData('text') || '')) e.preventDefault();
    });
    document.addEventListener('keydown', (e) => {
      if (document.querySelector('dialog:modal') || (S.view === 'setup' && X.setup.key(e))) return;
      const typing = e.target.closest('input, select, textarea');
      if (!typing && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) X.layout.redo(); else X.layout.undo();
        return;
      }
      if (e.key === 'Escape') {
        if (!$('keys').hidden) toggleKeys(false);
        else if (!$('rangecard').hidden) toggleRange(false);
        else if (X.edit.closeAdd()) { /* closed the + list */ }
        else if (X.violins.closeMenu()) { /* closed the factors */ }
        else if (S.card !== null) X.panel.closeCard();
        else if (X.edit.clearPicked()) { /* let the picked violins go */ }
        else if (S.view === 'flame' && X.flame.back()) { /* back within the profile */ }
        else if (X.nav.back()) { /* back to where the time views were before a jump in */ }
        else if (S.sel !== null) X.select(null);
        else if (S.name !== null) X.spans.pick(null);
        return;
      }
      if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === '?') { toggleKeys($('keys').hidden); return; }
      if ((e.key === 'Delete' || e.key === 'Backspace') && S.view === 'violins' && X.picked.size) { X.edit.removePicked(); e.preventDefault(); return; }
      if (S.view === 'flame' && X.flame.key(e)) { e.preventDefault(); return; }
      if (S.view === 'timeline' && (e.key === 'f' || e.key === 'F')) { X.nav.fitAll(); e.preventDefault(); return; }
      if (S.tab === 'violins') {
        if (e.key === '1') { changeView({mode:'share'}); }
        if (e.key === '2') { changeView({mode:'ms'}); }
      }
      if (S.view === 'violins') {
        if (e.key === 'f' || e.key === 'F') X.violins.fit();
        if (e.key === 'l' || e.key === 'L') { changeView({linear:!S.linear}); }
      }
    });
    X.on('name', () => { if (S.view === 'flame') X.flame.render(); });
    wireCard();
    new ResizeObserver(() => X.schedule(X.render)).observe(stage);
    // The controls wrap onto a second line when the chips outgrow one: what is below them moves down.
    new ResizeObserver(() => { X.nav.place(); X.schedule(X.render); }).observe($('controls'));
    // Pinch zoom moves no layout, so the canvases redraw for it once it settles.
    let zoomTimer = 0;
    const rezoom = () => {
      clearTimeout(zoomTimer);
      zoomTimer = setTimeout(() => { if (S.view === 'violins') X.violins.rezoom(); else if (S.view === 'flame') X.flame.render(); }, 120);
    };
    if (window.visualViewport) for (const e of ['resize', 'scroll']) window.visualViewport.addEventListener(e, rezoom);
    const dark = matchMedia('(prefers-color-scheme: dark)');
    const theme = () => { RC = null; X.violins.invalidate(); X.spans.invalidate(); X.render(); };
    (dark.addEventListener ? dark.addEventListener.bind(dark, 'change') : dark.addListener.bind(dark))(theme);
    new MutationObserver(theme).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  }

  // The unit's name where the markup leaves room for it.
  function nameUnit() {
    document.title = meta.title || X.UNIT;
    for (const el of document.querySelectorAll('[data-u]')) {
      for (const a of ['title', 'aria-label']) if (el.hasAttribute(a)) el.setAttribute(a, el.getAttribute(a).replaceAll('{unit}', X.UNIT));
      if (!el.children.length && el.textContent.includes('{unit}')) el.textContent = el.textContent.replaceAll('{unit}', X.UNIT);
    }
  }

  function start() {
    nameUnit();
    for (const el of document.querySelectorAll('[data-icon]')) el.outerHTML=X.icon(el.dataset.icon);
    X.report.init();
    X.setup.init();
    if (meta.sampled_cpu) {
      const tab = document.querySelector('[data-tab="timeline"]');
      tab.textContent = 'Samples';
      tab.title = 'Recorded stack order, weighted by sampled CPU time; gaps and waits are not measured';
    }
    X.tokens();
    X.violins.init();
    X.edit.init();
    X.download.init();
    X.layouts.init();
    X.flame.init();
    X.spans.init();
    X.panel.init();
    X.timeline.init();
    X.nav.init();
    wire();
    X.render();
    // Every span tree, which the violins are built from; until then the Phases tab says how far reading has got.
    X.on('chunk', () => { if (!X.layout.ready && S.view === 'violins') X.schedule(X.render); });
    X.on('layout', ({ownershipChanged} = {}) => {
      renderWhatif();
      X.violins.invalidate();
      X.spans.invalidate();
      X.flame.layoutChanged(ownershipChanged !== false);
      RC = null;
      X.render();
      X.panel.renderCard();
    });
    X.prefetchChunks();
    // Prepare another measure only when selected. Warming every scale after each edit
    // stalls large trees and evicts the currently visible columns from their cache.
  }

  const faces = ['400 12.5px "IBM Plex Sans"', '600 12.5px "IBM Plex Sans"', '500 11px "IBM Plex Sans"'];
  Promise.race([Promise.all(faces.map((f) => document.fonts.load(f))), new Promise((r) => setTimeout(r, 1500))]).then(start, start);
  window.ExplorerApp = { X, S };
  window.TX.select = X.select;
})();
