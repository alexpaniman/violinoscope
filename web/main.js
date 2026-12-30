// The page: the control rows, the filters (the legend and the compile-time range), selection, what-if, finding a
// compilation by pasting its id, and routing of the pointer and keys to the view on screen.
//
// Three things, each with one meaning everywhere. The filters choose which compilations every view shows. The time
// views share where in time they look (X.nav). The selected compilation is only ever highlighted, never shown
// alone; a filter that leaves it out clears it.
(function () {
  'use strict';
  const X = window.TX, S = X.S, data = X.data, meta = X.meta;
  const { $, esc, clamp } = X;

  // ---------------------------------------------------------------------------------------------------------
  // The tooltip: lines of text, the first in bold, or markup of its own (tipHtml) for the compact ones.
  let tipLines = null, tipHtml = null;
  X.tip = (lines, x, y) => {
    const tip = $('tip');
    if (!tipLines) { tip.replaceChildren(); tipLines=[]; tipHtml=null; }
    while (tipLines.length<lines.length) {
      const row=document.createElement('div'), k=tipLines.length;
      row.className=k===0 ? 't1' : k===2 ? '' : 'k';
      tip.appendChild(row);
      tipLines.push(row);
    }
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
    const tx=clamp(left,8,Math.max(8,stage.clientWidth-w-8));
    const ty=clamp(top,8,Math.max(8,stage.clientHeight-h-8));
    tip.style.transform = `translate(${Math.round(tx)}px, ${Math.round(ty)}px)`;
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
    X.setup.status();
    X.range.renderChip();
    renderNameChip();
    X.nav.syncOrder();
    syncControls();
    X.find.sync();
    X.viewLoader.refresh();
    X.panel.render();
    X.nav.place();
    if (S.view === 'violins') X.violins.render(opts);
    else if (S.view === 'flame') X.flame.render(opts);
    else if (S.view === 'setup') X.setup.render();
    else if (S.view === 'phase-overview') X.phaseTable.render();
    else if (S.view === 'timeline') X.timeline.render();
    else X.spans.render();
    X.find.refresh();
    if (S.card !== null) X.panel.placeCard();
    if (X.picker.open) X.picker.renderList(false);
    X.range.render();
  };

  // Only the pointer that began a gesture can finish it. A canceled gesture
  // may leave a pan in place, but must never commit a drop or a selection.
  let gesture=null;
  function cancelGesture() {
    if (!gesture) return false;
    const {stage,id,view}=gesture;
    gesture=null;
    if (view==='violins') X.violins.up(false);
    else X.flame.cancel();
    if (stage.hasPointerCapture(id)) stage.releasePointerCapture(id);
    return true;
  }
  X.go = (tab, mode) => {
    if (S.view==='setup' && X.setup.dirty) {
      // Selecting Setup again withdraws a queued tab switch.
      X.setup.whenReady(tab==='setup' ? null : ()=>X.go(tab,mode));
      return;
    }
    cancelGesture();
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
  const chartOptions=$('chart-options'), optionsButton=chartOptions.querySelector('summary');

  function syncControls() {
    const press = (sel, on) => document.querySelectorAll(sel).forEach((b) => b.setAttribute('aria-pressed', String(on(b.dataset))));
    $('controls').toggleAttribute('data-setup',S.tab==='setup');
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
    const violins=S.view==='violins' && X.violinDisplay.choices.length>0;
    const stacks=S.tab==='timeline' || (S.tab==='profile' && S.prof!=='compare');
    $('violin-display').hidden=!violins;
    $('slab-colors').hidden=!stacks;
    $('time-arrangement').hidden=S.tab!=='timeline' || !!X.meta.sampled_cpu;
    if (violins) press('[data-violin-mode]',d=>d.violinMode===X.violinDisplay.mode);
    chartOptions.hidden=!violins && !stacks;
    const options=violins ? 'Violin display' : S.tab==='profile' ? 'Flame graph options' : X.timeViewTitle+' options';
    if (chartOptions.hidden || optionsButton.title!==options) chartOptions.open=false;
    optionsButton.title=options;
    optionsButton.setAttribute('aria-label',options);
    syncProgress();
  }

  function syncProgress() {
    $('open-setup').setAttribute('aria-busy',String(S.view!=='setup' && X.setup.dirty));
  }
  function stepHistory(direction) {
    if (X.picker.cancelAdd() || X.setup.locked) return;
    const owner=X.history.next(direction);
    if (owner==='setup') X.setup.step(direction);
    else if (owner==='layout') X.layout[direction]();
  }

  // The span picked, wherever it was picked: shown in every tab, as a selected compilation is.
  function renderNameChip() {
    $('name-chip').hidden = S.name === null;
    if (S.name === null) return;
    const html = `<i class="span-glyph"></i><b>${esc(S.name)}</b>`;
    if ($('name-text').innerHTML !== html) $('name-text').innerHTML = html;
    $('name-text').title = `${S.name} is highlighted in Spans, Flame graph and ${X.timeViewTitle}. Click to see callers and callees.`;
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
    X.timeline.selectionChanged(opts && opts.keepWindow);
    if (S.view==='spans' || S.view==='phase-overview' || (S.view==='flame' && S.flame==='heavy')) {X.render();return;}
    X.nav.draw();
    X.range.render();
  };
  // A selection the filters leave out is cleared.
  X.dropHiddenSelection = () => {
    if (S.sel!==null && !X.unitVisible(data.units[S.sel])) X.select(null);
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
  X.setFactor = (id, f) => X.layout.setFactor(id,f);

  // ---------------------------------------------------------------------------------------------------------
  X.toast = (text) => {
    const t = $('toast');
    t.textContent = text;
    t.hidden = false;
    clearTimeout(t.timer);
    t.timer = setTimeout(() => { t.hidden = true; }, 2600);
  };

  // IDs and labels can repeat across recordings. Search the visible units
  // first and let successive pastes visit ties in recording order.
  function pasted(text) {
    if (X.layout.ready && /^\s*\{\s*"format"\s*:\s*"violinoscope-layout"/.test(text)) {
      X.layouts.importText(text).catch(error=>X.toast('Couldn’t import layout. '+error.message));
      return true;
    }
    const q = text.trim().toLowerCase();
    if (!q) return false;
    const matches=[];
    let best=0, hidden;
    for (let i=0;i<data.units.length;i++) {
      const u=data.units[i];
      const rank=u.t?.toLowerCase()===q ? 3 : u.l.toLowerCase()===q ? 2 :
        q.length>=6 && u.fp?.toLowerCase().startsWith(q) ? 1 : 0;
      if (!rank || rank<best) continue;
      if (!X.unitVisible(u)) { hidden=u; continue; }
      if (rank>best) { best=rank;matches.length=0; }
      matches.push(i);
    }
    if (!matches.length) {
      X.toast(hidden ? `${hidden.l} is left out by the filters` : `No matching ${X.UNIT} label, trace ID or fingerprint`);
      return true;
    }
    const at=(matches.indexOf(S.sel)+1)%matches.length, i=matches[at];
    X.select(i);
    if (matches.length>1) X.toast(`${X.groupName(data.units[i].g)} · ${at+1} of ${matches.length} · Paste again for the next match`);
    return true;
  }

  // ---------------------------------------------------------------------------------------------------------
  // Wiring.

  function changeView(settings) {
    Object.assign(S,settings);
    if ('range' in settings) { X.dropHiddenSelection(); X.spans.invalidate(); }
    X.layouts.saveView();
    X.render();
  }

  function wireChartOptions() {
    for (const [value,name,title] of X.violinDisplay.choices) {
      const option=document.createElement('button');
      option.type='button';
      option.dataset.violinMode=value;
      option.textContent=name;
      option.title=title;
      $('violin-display').append(option);
    }
    function closeOptions() {
      chartOptions.open=false;
      optionsButton.focus({preventScroll:true});
    }
    chartOptions.querySelectorAll('button').forEach(b=>b.addEventListener('click',()=>{
      const {violinMode,timeline,slabColor}=b.dataset;
      closeOptions();
      if (violinMode) X.violinDisplay.select(violinMode);
      else if (timeline) X.nav.arrange(timeline);
      else if (slabColor) {
        S.slabColors[S.tab] = slabColor;
        X.render();
      }
    }));
    chartOptions.addEventListener('keydown',e=>{
      if (e.key==='Escape' && chartOptions.open) {
        e.stopPropagation();closeOptions();
      } else if (e.key==='ArrowDown' || e.key==='ArrowUp' ||
                 (e.target.dataset.violinMode && (e.key==='ArrowLeft' || e.key==='ArrowRight'))) {
        e.preventDefault();
        chartOptions.open=true;
        const items=[...chartOptions.querySelectorAll('[role=group]:not([hidden]) button')];
        const i=items.indexOf(e.target);
        const step=e.key==='ArrowDown' || e.key==='ArrowRight' ? 1 : -1;
        const next=i<0 ? items.find(b=>b.getAttribute('aria-pressed')==='true') : items[(i+step+items.length)%items.length];
        next?.focus();
      }
    });
    chartOptions.addEventListener('focusout',e=>{
      if (e.relatedTarget && !chartOptions.contains(e.relatedTarget)) chartOptions.open=false;
    });
  }

  function wire() {
    X.on('history', (event) => {
      syncProgress();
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
    wireChartOptions();
    document.querySelectorAll('#prof-modes button').forEach((b) => b.addEventListener('click', () => X.go('profile', b.dataset.prof)));
    document.querySelectorAll('#table-modes button').forEach((b) => b.addEventListener('click', () => { S.tableTree = b.dataset.tree === 'true'; X.spans.invalidate(); X.render(); }));
    $('name-text').addEventListener('click', () => X.go('profile', 'callers'));
    $('name-clear').addEventListener('click', () => X.spans.pick(null));
    X.on('name', () => {renderNameChip();syncControls();});

    const stage = $('stage');
    // By the path the event took, as its target may be gone by now: a card redrawn by its own click.
    const OWN = '.plot-select, #v-scroll, #v-scroll-y, #violins[data-guide], #v-start, #controls, #layout-menu, #dataset-menu, #overview, #rangecard, #tip, #card-pop, #view-loading, #spans, #timeline, #phase-overview, #setup, #keys, #toast, #load-error, #v-add, #v-merge, #v-hide, #v-actions, .name-edit';
    const own = (e) => e.composedPath().some((el) => el.matches && el.matches(OWN));
    const at = (e) => { const b = stage.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top]; };
    stage.addEventListener('pointermove', (e) => {
      if (gesture && gesture.id!==e.pointerId) return;
      if (own(e)) { if (S.view === 'violins') X.violins.leave(e); return; }
      const [px, py] = at(e);
      if (S.view === 'violins') X.violins.move(e, px, py);
      else if (S.view === 'flame') X.flame.move(e, px, py);
    });
    stage.addEventListener('pointerleave', (e) => {
      if (gesture?.id===e.pointerId && !stage.hasPointerCapture(e.pointerId)) cancelGesture();
      if (S.view === 'violins') X.violins.leave(); else X.hideTip();
    });
    stage.addEventListener('pointerdown', (e) => {
      if (!e.isPrimary || own(e) || e.button !== 0 || !['flame','violins'].includes(S.view)) return;
      cancelGesture();
      gesture={stage,id:e.pointerId,view:S.view};
      const [px, py] = at(e);
      if (S.view === 'flame') { stage.setPointerCapture(e.pointerId); X.flame.down(px, py); }
      if (S.view === 'violins' && X.violins.down(e, px, py)) stage.setPointerCapture(e.pointerId);
    });
    stage.addEventListener('pointerup', (e) => {
      if (gesture?.id!==e.pointerId) return;
      gesture=null;
      if (S.view === 'violins') X.violins.up();
      if (own(e) && S.view !== 'flame') return;
      const [px, py] = at(e);
      if (S.view === 'flame') X.flame.up(e, px, py);
    });
    stage.addEventListener('pointercancel', e=>{if (gesture?.id===e.pointerId) cancelGesture();});
    stage.addEventListener('lostpointercapture', e=>{if (e.target===stage && gesture?.id===e.pointerId) cancelGesture();});
    window.addEventListener('blur',cancelGesture);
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

    function dismissOutside(target) {
      if (target.closest('dialog')) return;
      if (!chartOptions.contains(target)) chartOptions.open=false;
      if (!target.closest('#find')) X.find.collapse();
      if (!$('rangecard').hidden && !target.closest('#rangecard,#range-chip')) X.range.close();
      if (S.card!==null && !target.closest('#card-pop,#v-add,[data-col]')) X.panel.closeCard();
      if (!target.closest('#v-factor-menu,[data-pill]')) X.violins.closeMenu();
      if (!target.closest('#v-add,#v-start,[data-add],[data-made-add],[data-hidden-items]')) X.picker.closeAdd();
    }
    document.addEventListener('pointerdown',e=>dismissOutside(e.target));
    $('whatif-clear').addEventListener('click', () => X.layout.clearFactors());
    document.addEventListener('paste', (e) => {
      if (document.querySelector('dialog:modal')) return;
      if (e.target.isContentEditable || e.target.closest?.('input, textarea')) return;
      if (pasted((e.clipboardData || window.clipboardData).getData('text') || '')) e.preventDefault();
    });
    document.addEventListener('keydown', (e) => {
      if (document.querySelector('dialog:modal') || e.defaultPrevented || e.isComposing) return;
      if (e.key==='Escape' && cancelGesture()) {e.preventDefault();return;}
      if (e.key==='Escape' && X.layouts.cancelSuggestion()) {e.preventDefault();return;}
      if (S.view==='setup' && X.setup.key(e)) return;
      const typing=e.target.isContentEditable || e.target.closest('input:not([type=checkbox],[type=radio]),textarea');
      if (!typing && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        stepHistory(e.shiftKey?'redo':'undo');
        return;
      }
      if (!typing && !e.metaKey && !e.ctrlKey && !e.altKey && e.key==='/') {
        e.preventDefault();cancelGesture();
        if (X.picker.focusFilter()) return;
        dismissOutside($('find'));X.find.open();return;
      }
      if (e.key === 'Escape') {
        if (!$('rangecard').hidden) X.range.close();
        else if (X.picker.cancelAdd() || X.picker.closeAdd()) { /* canceled an edit or closed the + list */ }
        else if (X.violins.closeMenu()) { /* closed the factors */ }
        else if (X.panel.closeCard()) { /* dismissed a phase or its pending click */ }
        else if (!typing && X.find.close()) { /* return to the full view */ }
        else if (X.edit.clearPicked()) { /* let the picked violins go */ }
        else if (S.view === 'flame' && X.flame.back()) { /* back within the profile */ }
        else if (X.nav.back()) { /* back to where the time views were before a jump in */ }
        else if (S.sel !== null) X.select(null);
        else if (S.name !== null) X.spans.pick(null);
        return;
      }
      if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === '?') { e.preventDefault(); cancelGesture(); X.showHelp(); return; }
      // Closed selectors can use search and history. Leave letters,
      // numbers and arrows to their native type-ahead navigation.
      if (e.target.closest('select')) return;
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
    X.range.init(range => changeView({range}));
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
    const theme = () => { X.range.invalidate(); X.violins.invalidate(); X.spans.invalidate(); X.render(); };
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
    X.datasetMenu.init();
    X.report.init();
    X.find.init();
    X.setup.init();
    if (meta.sampled_cpu) {
      const tab = document.querySelector('[data-tab="timeline"]');
      tab.textContent = X.timeViewTitle;
      tab.title = 'Stacks in recording order, weighted by sampled CPU time. Waits and gaps are excluded.';
      $('tl-modes').setAttribute('aria-label',X.timeViewTitle);
    }
    X.tokens();
    X.violins.init();
    X.edit.init();
    X.picker.init();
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
    function renderScenario() {
      renderWhatif();
      X.violins.invalidate();
      X.range.invalidate();
      X.render();
    }
    X.on('scenario', renderScenario);
    X.on('layout', () => {
      X.spans.invalidate();
      X.flame.layoutChanged();
      renderScenario();
    });
    const errorBox=$('load-error');
    X.on('chunk',k=>{ if (+errorBox.dataset.chunk===k) errorBox.hidden=true; });
    X.on('loadError',({k,error})=>{
      errorBox.dataset.chunk=k;
      errorBox.querySelector('span').textContent='Couldn’t load trace part '+(k+1)+' of '+X.chunkCount+'. '+error.message;
      errorBox.hidden=false;
    });
    errorBox.querySelector('button').onclick=()=>{
      errorBox.hidden=true;
      X.prefetchChunks();
    };
    X.prefetchChunks();
  }

  start();
})();
