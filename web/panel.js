// The selected unit's trace chip and the current phase detail card.
(function () {
  'use strict';
  const X = window.TX, S = X.S, data = X.data;
  const { $, esc, clamp, n1 } = X;

  let chip, card, anchorLeft, chipHtml, cardKey, pendingOpen;

  function init() {
    chip = $('sel-chip'); card = $('card-pop');
    document.addEventListener('pointerdown',cancelOpen,true);
    window.addEventListener('blur',cancelOpen);
    // Below the plot's minimum height, the viewport can resize while the stage stays the same size.
    window.addEventListener('resize', () => { if (S.card !== null) placeCard(); });
    chip.addEventListener('click', (e) => {
      if (e.target.closest('[data-clear]')) { X.select(null); return; }
      const copy = e.target.closest('[data-copy]');
      if (copy) {
        const manual = () => {
          if (!copy.isConnected) return;
          const field=document.createElement('input');
          field.readOnly=true;
          field.value=copy.dataset.copy;
          field.setAttribute('aria-label','Trace ID');
          field.onblur=()=>field.replaceWith(copy);
          field.oncopy=()=>setTimeout(()=>field.blur(),0);
          field.onkeydown=e=>{ if (e.key==='Escape') { e.stopPropagation(); field.blur(); copy.focus(); } };
          copy.replaceWith(field);
          field.focus();
          field.select();
          X.toast('Copy the selected trace ID');
        };
        if (!navigator.clipboard?.writeText) { manual(); return; }
        navigator.clipboard.writeText(copy.dataset.copy).then(()=>X.copied(copy), manual);
      }
    });
    card.addEventListener('click', (e) => {
      const swatch=e.target.closest('[data-phase-hue]');
      if (swatch) {
        X.layout.setColor(S.card,swatch.dataset.phaseHue);
        card.querySelector('.card-palette summary')?.focus({preventScroll:true});
        return;
      }
      if (e.target.closest('[data-close]')) { closeCard(); return; }
      const level=e.target.closest('[data-unskip]');if(level){X.layout.unskip(level.dataset.unskip);return;}
      const toggle = e.target.closest('[data-made]');
      if (toggle) {
        madeOpen = !madeOpen;
        toggle.setAttribute('aria-expanded', String(madeOpen));
        toggle.closest('.made').classList.toggle('open', madeOpen);
        return;
      }
      const more=e.target.closest('[data-made-add]');if(more){X.picker.openAdd(S.card,more.getBoundingClientRect());return;}
      const hidden=e.target.closest('[data-hidden-items]');if(hidden){X.picker.openAdd(S.card,hidden.getBoundingClientRect(),'hidden');return;}
      const action = e.target.closest('[data-member-visibility], [data-member-remove]');
      if (action) {
        const section = action.closest('.made');
        const scroll = section.scrollTop, cardScroll = card.scrollTop;
        const selector = action.hasAttribute('data-member-remove') ? '[data-member-remove]' : '[data-member-visibility]';
        const index = [...section.querySelectorAll(selector)].indexOf(action);
        if (action.hasAttribute('data-member-remove')) X.layout.remove([action.dataset.memberRemove]);
        else {
          const id = action.dataset.memberVisibility;
          if (X.layout.isHidden(id)) X.layout.unskip(id);
          else X.layout.hide(id);
        }
        const updated = card.querySelector('.made');
        if (!card.hidden && updated) {
          updated.scrollTop = scroll;
          card.scrollTop = cardScroll;
          const buttons = updated.querySelectorAll(selector);
          (buttons[Math.min(index, buttons.length - 1)] || updated.querySelector('[data-made]')).focus();
        }
        return;
      }
      const member=e.target.closest('[data-reveal-part]');if(member){const id=member.dataset.revealPart;if(!X.layout.shown(id))X.layout.add([id],S.card);openCard(id,card.getBoundingClientRect());return;}
      const part=e.target.closest('[data-open-part]');if(part){openCard(part.dataset.openPart,card.getBoundingClientRect());return;}
      const act = e.target.closest('[data-act], button[data-rename]');
      if (!act) return;
      const id = S.card;
      if (act.dataset.act === 'hide') { closeCard(); X.layout.hide(id); }
      else if (act.dataset.act === 'reset') { closeCard(); X.layout.fresh(); }
      else if (act.dataset.act === 'saved') { closeCard(); X.layout.reset(); }
      else if (act.dataset.act === 'callers') { const name = X.layout.spanNames(id)[0]; closeCard(); X.spans.pick(name); X.go('profile', 'callers'); }
      else if (act.dataset.act === 'paths') X.setup.findName(X.layout.spanNames(id)[0]);
      else if (act.dataset.act === 'split') { closeCard(); X.layout.ungroup(id); }
      else if (act.dataset.rename !== undefined) {
        const h = card.querySelector('h3');
        h.innerHTML = `<input data-rename aria-label="Name" value="${esc(X.layout.label(id))}">`;
        const input = h.querySelector('input');
        input.focus();
        input.select();
      }
    });
    card.addEventListener('keydown', (e) => {
      const palette=e.target.closest('.card-palette[open]');
      if (e.key==='Escape' && palette) {
        e.preventDefault();
        e.stopPropagation();
        palette.open=false;
        palette.querySelector('summary').focus();
        return;
      }
      if (!e.target.matches('input[data-rename]') || !['Enter', 'Escape'].includes(e.key)) return;
      e.preventDefault();
      e.stopPropagation();
      finishRename(e.target, e.key === 'Enter');
      card.querySelector('.title-edit')?.focus();
    });
    card.addEventListener('focusout', (e) => {
      if (S.card !== null && e.target.matches('input[data-rename]')) finishRename(e.target, true);
    });
  }

  function finishRename(input, save) {
    input.removeAttribute('data-rename');
    if (save) X.layout.rename(S.card, input.value);
    // An unchanged name or Escape also ends the edit.
    if (input.isConnected) renderCard();
  }

  const keyOfCard=()=>JSON.stringify([S.card,X.layout.version,X.viewKey(),X.T.scheme]);
  function render() {
    if (S.card!==null && cardKey!==keyOfCard()) renderCard();
    if (S.sel === null) {
      if (chipHtml) { chip.hidden = true; chip.innerHTML = chipHtml = ''; }
      return;
    }
    const i = S.sel, u = data.units[i], T = X.T, side = X.sideKey(u.g);
    const times = [`${X.fmtMs(u.ms)}`, u.cpu !== null && u.cpu !== undefined ? `${X.fmtMs(u.cpu)} CPU` : '', X.proj() ? `${X.fmtMs(X.totalMs(i, false))} if the scenario held` : '']
      .filter(Boolean).join(' · ');
    chip.hidden = false;
    const html = `<span class="chip" title="${esc(`${u.l}, ${X.groupName(u.g)}: ${times}\n${X.runTitle(X.runOf(i))}`)}">`
      + `${X.glyph(S.side[u.g], T[side])}<b>${esc(u.l)}</b><span>${X.fmtMs(u.ms)}</span></span>`
      + `<button class="chip-x" type="button" data-copy="${esc(u.t)}" title="Copy its trace id, ${esc(u.t)}" aria-label="Copy its trace id">${X.icon('copy',14)}</button>`
      + `<button class="chip-x" type="button" data-clear title="Clear the selection (Esc)" aria-label="Clear the selection">${X.icon('x',14)}</button>`;
    if (html!==chipHtml) chip.innerHTML=chipHtml=html;
  }

  // ---------------------------------------------------------------------------------------------------------
  // The part card.

  function cancelOpen() {
    if (!pendingOpen) return false;
    clearTimeout(pendingOpen);
    pendingOpen=null;
    return true;
  }
  function openCard(id, anchor, delay=0) {
    cancelOpen();
    if (delay) {
      const chart=X.violins.G;
      pendingOpen=setTimeout(()=>{
        pendingOpen=null;
        if (S.view==='violins' && X.violins.G===chart && !$('violins').inert) openCard(id,anchor);
      },delay);
      return;
    }
    S.card = id;
    card.dataset.part = id;
    card.hidden = false;
    anchorLeft = anchor.left - $('stage').getBoundingClientRect().left;
    card.scrollTop = 0;
    renderCard();
    placeCard();
    X.violins.drawHover();
  }
  function placeCard() {
    // Beside its column, from the top of the plot, inside the stage.
    const stage = $('stage').getBoundingClientRect(), G = X.violins.G;
    const c = G ? G.p.cols.findIndex((col) => col.id === S.card) : -1;
    const bottom = Math.min(stage.bottom, window.innerHeight) - stage.top;
    const inset = Math.max(0, -stage.top) + 12;
    const top = clamp(X.contentTop() - 4, inset, Math.max(inset, bottom - 180));
    card.style.maxHeight = `${Math.max(0, bottom - top - 12)}px`;
    const w = card.offsetWidth;
    let left;
    if (c >= 0) {
      const x = G.xOf(c), room = G.colW / 2 + 10;
      left = x + room + w < stage.width - 12 ? x + room : x - room - w;
    } else left = anchorLeft;
    left = clamp(left, 12, stage.width - w - 12);
    card.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
  }
  function closeCard() {
    const pending=cancelOpen();
    if (S.card === null) return pending;
    S.card = null;
    card.hidden = true;
    X.violins.drawHover();
    return true;
  }

  // The card describes measured time across visible units. It is
  // independent of what-if settings and the highlighted query.
  function renderCard() {
    if (S.card === null) return;
    const root = S.card === X.ROOT, k = root ? -1 : data.columnIndex.get(S.card);
    if (!root && k === undefined) { closeCard(); return; }
    const col = root ? { id: X.ROOT, label: X.UNIT, root } : {...data.columns[k],base:k};
    const groups = X.phaseStats.groups().filter(g=>g.units.length);
    let html = cardHeader(col) + totals(col,groups);
    if (root) {
      html += `<div class="card-row"><button type="button" class="text-btn small" data-act="reset" title="Only ${esc(X.UNIT)}">Start over</button>`
        + `${X.layout.saved ? '<button type="button" class="text-btn small" data-act="saved" title="The violins this page was saved with">Back to the saved violins</button>' : ''}</div>`;
    } else {
      if (col.dependency) html += `<p class="runs-line">Includes dependency-group coverage${col.second ? '' : ' within the enclosing phase'}. Actual blocked time can differ.</p>`;
      else if (col.independent) html += '<p class="runs-line">Separate logical flow · measured independently of the elapsed-time breakdown.</p>';
      const blocked=X.layout.blockedBy(col.id);if(blocked)html+=`<p class="runs-line">Counted in ${esc(X.layout.label(blocked))} above.</p>`;
      html+=shareScatter(k,groups);
      if (X.layout.isRest(col.id)) html+='<p class="runs-line">Time left after subtracting all children, including hidden ones.</p>';
      else if (col.merged) html+=madeOf(col.id,groups);
      else html+=callsOf(k,groups,col);
    }
    card.innerHTML = html;
    cardKey=keyOfCard();
  }

  function cardHeader(col) {
    const root = col.root, rest = X.layout.isRest(col.id);
    const crumbs = [];
    for (let p = root ? -1 : X.parentIdx[col.base]; p >= 0; p = X.parentIdx[p]) crumbs.unshift(p);
    // Where it sits, with the levels taken out from between, muted: a click puts one back.
    const skipped = (id) => X.layout.skippedAbove(id).map((s) => `<button type="button" class="skipped" data-unskip="${esc(s)}" title="Put ${esc(X.layout.label(s))} back, with what is under it">${esc(X.layout.label(s))}</button>`);
    const where = (!root && col.second ? ['<span>Projections</span>'] : [])
      .concat(crumbs.flatMap((p) => [...skipped(data.columns[p].id), `<button type="button" data-open-part="${esc(data.columns[p].id)}">${esc(data.columns[p].label)}</button>`]))
      .concat(root ? [] : skipped(col.id));
    // Cross-view links follow the selector, even if the violin has a
    // custom label. A group or synthetic remainder has no single call.
    const names = root || rest || col.merged ? [] : X.layout.spanNames(col.id);
    const name = names.length === 1 && names[0] !== window.ViolinTree.GAP ? names[0] : null;
    const navigate = name && X.layout.hasName(name);
    const tools = root ? [] : [
      navigate ? `<button type="button" class="quiet-btn" data-act="callers" title="View callers of ${esc(name)} in the flame graph" aria-label="View callers">${X.icon('callers')}</button>` : '',
      navigate ? `<button type="button" class="quiet-btn" data-act="paths" title="Find in Setup · ${esc(name)}" aria-label="Find in Setup">${X.icon('search')}</button>` : '',
      !rest && !X.layout.expandable(col.id) ? `<button type="button" class="quiet-btn" data-hidden-items title="Reveal Rest" aria-label="Reveal Rest">${X.icon('plus',14)}</button>` : '',
      !rest ? colorMenu(col.id) : '',
      col.merged ? '<button type="button" class="text-btn small" data-act="split">Split up</button>' : '',
      `<button type="button" class="quiet-btn" data-act="hide" title="Hide, keeping its share" aria-label="Hide violin">${X.visibilityIcon(true)}</button>`];
    const title = root ? esc(col.label) : `<button type="button" class="title-edit" data-rename title="Rename it">${esc(col.label)}</button>`;
    return `<div class="card-top"><h3>${col.merged ? typeIcon() : ''}${title}</h3>`
      + (name && name !== col.label ? `<p class="recorded-name" title="Recorded name">${esc(name)}</p>` : '')
      + (where.length ? `<div class="crumbs">${where.join(' › ')}</div>` : '')
      + (tools.length ? `<div class="card-tools">${tools.join('')}</div>` : '')
      + `<button class="quiet-btn card-close" type="button" data-close aria-label="Close">${X.icon('x',14)}</button></div>`;
  }

  function colorMenu(id) {
    const current=X.layout.colorChoice(id), hue=X.layout.familyOf(id);
    const choices=['auto','none',...window.ViolinTree.phaseHues].map(key=>{
      const name=key==='none' ? 'No color' : key[0].toUpperCase()+key.slice(1);
      const label=X.T.phasePalette[key] ? `<i style="--swatch:${X.T.phasePalette[key]}"></i>` : name;
      return `<button type="button" data-phase-hue="${key}" aria-label="${name}" title="${name}" aria-pressed="${current===key}">${label}</button>`;
    });
    return `<details class="card-palette"><summary class="quiet-btn" title="Branch color" aria-label="Branch color"><i style="--swatch:${X.T.phasePalette[hue] || 'transparent'}"></i></summary>`
      + `<div role="group" aria-label="Branch color">${choices.join('')}</div></details>`;
  }

  function totals(col,groups) {
    if (!groups.length) return '<p class="runs-line">No units in view.</p>';
    const counts=col.root ? null : data.measuredColumns[col.base].count;
    const derived=col.root ? null : X.layout.derivedTest(col.id);
    // Groups and remainders have attributed time but no invocation of their own.
    const hasCalls=col.root || !(col.merged || X.layout.isRest(col.id));
    const rows=groups.map(({key,name,role,units})=>{
      const {value,count}=X.phaseStats.samples(col,units,'ms','total');
      const share=col.root ? null : X.phaseStats.samples(col,units,'share','total').value;
      const calls=hasCalls ? counts ? units.reduce((s,i)=>s+counts[i],0) : count : 0;
      const each=calls && !derived?.(units) ? X.fmtUs(value/calls) : '–';
      const tip=`${name} · ${X.fmtInt(count)} of ${X.fmtInt(units.length)} observed`;
      return `<tr title="${esc(tip)}"><td>${X.glyph(role,X.T[key],name)}${count ? X.fmtTotal(value) : 'N/A'}</td>`+
        (col.root ? '' : `<td>${X.fmtPct(share)}</td>`)+
        (hasCalls ? `<td>${count ? X.fmtInt(calls) : '–'}</td><td>${each}</td>` :
          `<td>${X.fmtInt(count)} / ${X.fmtInt(units.length)}</td>`)+'</tr>';
    });
    return '<table class="totals"><thead><tr><th class="k" title="Total measured time">Time</th>'+
      (col.root ? '' : `<th title="Share of all visible ${esc(X.UNIT)} time">Share</th>`)+
      (hasCalls ? '<th title="Recorded calls">Calls</th><th title="Total attributed time divided by recorded calls">Time / call</th>' :
        '<th title="Units with a measurement">Observed</th>')+
      '</tr></thead><tbody>'+rows.join('')+'</tbody></table>';
  }

  function callsOf(k,groups,col) {
    const derived=X.layout.derivedTest(col.id);
    if (derived && groups.some(({units})=>derived(units)))
      return '<p class="runs-line">Setup inferred time from child spans. Only recorded calls are counted.</p>';
    const calls=data.measuredColumns[k].count;
    let repeated=0;
    for (const {units} of groups) for (const i of units) {
      if (!calls[i]) continue;
      if (repeated && calls[i]!==repeated) return callsScatter(k,groups);
      repeated=calls[i];
    }
    return repeated>1 ? `<p class="runs-line">${X.fmtInt(repeated)} calls per observed unit</p>` : '';
  }

  const typeIcon = () => '<span class="definition-icon" title="Group">⊞</span>';
  let madeOpen = true;

  function madeOf(id,groups) {
    const members=X.layout.members(id);
    const rows = members.map(member => {
      const key = esc(member), label = esc(X.layout.label(member));
      const col={id:member,times:X.layout.msOf(member)};
      const shares=groups.map(({key,name,units})=>{
        const {value}=X.phaseStats.samples(col,units,'share','total');
        return `<span title="${esc(name)}" style="color:${X.T[key]}">${X.phaseStats.format(value,'share')}</span>`;
      });
      const hidden=X.layout.isHidden(member);
      return `<div class="member${hidden ? ' member-hidden' : ''}">${X.layout.isMerged(member) ? typeIcon() : ''}`
        + `<button type="button" class="text-btn input-label" data-reveal-part="${key}" title="Reveal and inspect">${label}</button>`
        + `<span class="pct">${shares.join('')}</span>`
        + `<button type="button" class="quiet-btn" data-member-visibility="${key}" title="${hidden ? 'Show member' : 'Hide, keeping its share'}" aria-label="${hidden ? 'Show' : 'Hide'} ${label}">${X.visibilityIcon(!hidden)}</button>`
        + `<button type="button" class="quiet-btn" data-member-remove="${key}" title="Delete member" aria-label="Delete ${label}">${X.icon('trash-2',14)}</button></div>`;
    });
    return `<section class="made${madeOpen ? ' open' : ''}"><div class="made-head">`
      + `<button type="button" class="made-toggle" data-made aria-expanded="${madeOpen}" aria-controls="card-members">${X.icon('chevron-right',10)}<span class="section-title">Made of</span><span class="n">${members.length}</span></button>`
      + `<span class="member-share" title="Share of all visible ${esc(X.UNIT)} time">Share</span>`
      + `<button type="button" class="quiet-btn" data-made-add title="Add a member" aria-label="Add a member">${X.icon('plus',14)}</button>`
      + `</div><div class="members" id="card-members">${rows.join('')}</div></section>`;
  }

  // One SVG stroke per series. Points coinciding after rounding to the
  // drawing grid share a mark. Repeated traces need no duplicate commands.
  function scatterMarks(points,xOf,yOf,height) {
    const stride=height*10+1, series=new Map();
    for (const [key,x,y] of points) {
      if (!series.has(key)) series.set(key,new Set());
      series.get(key).add(Math.round(xOf(x)*10)*stride+Math.round(yOf(y)*10));
    }
    const paths=[];
    for (const [key,marks] of series) {
      let d='';
      for (const p of marks) d+='M'+Math.floor(p/stride)/10+' '+(p%stride)/10+'h0';
      paths.push(`<path d="${d}" stroke="${X.T[key]}" stroke-width="2.6" stroke-opacity="${key==='left' ? .3 : .9}" stroke-linecap="round" fill="none"/>`);
    }
    return paths.join('');
  }

  function shareScatter(k, groups) {
    const T = X.T, W = 320, H = 132, L = 40, Rt = 8, Tp = 6, B = 28;
    const pts = [];
    const present=X.layout.availability(data.columns[k].id);
    let xmin = Infinity, xmax = -Infinity, ymax = 0;
    for (const {key,units} of groups) for (const i of units) {
      if (!present[i] || !(data.units[i].ms>0)) continue;
      const x = Math.log10(data.units[i].ms), y = X.partMs(i,k,true)/data.units[i].ms;
      xmin = Math.min(xmin, x); xmax = Math.max(xmax, x); ymax = Math.max(ymax, y);
      pts.push([key, x, y]);
    }
    if (pts.length < 3 || ymax <= 0) return '';
    xmin = Math.floor(xmin); xmax = Math.max(xmin + 1, Math.ceil(xmax));
    const step = X.niceStep(ymax,4);
    const y1 = Math.ceil(ymax / step) * step;
    const Xp = (x) => L + (x - xmin) / (xmax - xmin) * (W - L - Rt), Yp = (y) => Tp + (1 - y / y1) * (H - Tp - B);
    const out = [`<section class="card-chart"><p class="section-title">Share against ${esc(X.UNIT)} time</p><svg width="100%" viewBox="0 0 ${W} ${H}" role="img" aria-label="Its share of each ${esc(X.UNIT)} span against that span's time">`];
    for (const y of X.gridTicks(0,y1,step)) {
      out.push(`<path d="M${L} ${n1(Yp(y))}H${W - Rt}" stroke="${T.grid}"/>`);
      out.push(X.txt(L - 6, Yp(y), y ? `${X.round3(y * 100)}%` : '0', { anchor: 'end', base: 'central', fill: T.muted, size: 10.5, tabular: true }));
    }
    const stride=Math.ceil((xmax-xmin)/5);
    for (let e = xmin; e <= xmax; e+=stride) {
      out.push(`<path d="M${n1(Xp(e))} ${Tp}V${H - B}" stroke="${T.grid}"/>`);
      out.push(X.txt(Xp(e), H - B + 13, X.decade(10 ** e), { anchor: e === xmax ? 'end' : 'middle', fill: T.muted, size: 10.5, tabular: true }));
    }
    out.push(X.txt((L + W - Rt) / 2, H - 2, `${X.UNIT} time`, { anchor: 'middle', fill: T.muted, size: 10.5 }));
    out.push(scatterMarks(pts,Xp,Yp,H));
    out.push('</svg></section>');
    return out.join('');
  }

  function callsScatter(k, groups) {
    const T = X.T, W = 320, H = 140, L = 46, Rt = 8, Tp = 6, B = 28;
    const pts = [];
    let xmax = 1, ymin = Infinity, ymax = -Infinity;
    for (const {key,units} of groups) for (const i of units) {
      const n = data.measuredColumns[k].count[i], ms = X.partMs(i,k,true);
      if (n < 1 || ms <= 0) continue;
      const x = Math.log10(n), y = Math.log10(ms);
      xmax = Math.max(xmax, x); ymin = Math.min(ymin, y); ymax = Math.max(ymax, y);
      pts.push([key, x, y]);
    }
    if (!pts.length) return '';
    ymin = Math.floor(ymin * 2) / 2; ymax = Math.ceil(ymax * 2) / 2;
    if (ymin===ymax) { ymin-=.5; ymax+=.5; }
    const x1 = Math.max(1, Math.ceil(xmax * 4) / 4);
    const Xp = (x) => L + x / x1 * (W - L - Rt), Yp = (y) => Tp + (ymax - y) / (ymax - ymin) * (H - Tp - B);
    const out = [`<section class="card-chart"><p class="section-title">Time by call count</p><svg width="100%" viewBox="0 0 ${W} ${H}" role="img" aria-label="Time by call count for each ${esc(X.UNIT)} span">`,
      `<defs><clipPath id="sc"><rect x="${L}" y="${Tp}" width="${W - L - Rt}" height="${H - Tp - B}"/></clipPath></defs>`];
    const stride=Math.ceil((ymax-ymin)/6);
    for (let e = Math.ceil(ymin); e <= ymax; e+=stride) {
      out.push(`<path d="M${L} ${n1(Yp(e))}H${W - Rt}" stroke="${T.grid}"/>`);
      out.push(X.txt(L - 6, Yp(e), X.decade(10 ** e), { anchor: 'end', base: 'central', fill: T.muted, size: 10.5, tabular: true }));
    }
    for (let e = 0; e <= x1; e++) {
      out.push(`<path d="M${n1(Xp(e))} ${Tp}V${H - B}" stroke="${T.grid}"/>`);
      out.push(X.txt(Xp(e), H - B + 13, X.fmtInt(10 ** e), { anchor: e===x1 ? 'end' : 'middle', fill: T.muted, size: 10.5, tabular: true }));
    }
    out.push(X.txt((L + W - Rt) / 2, H - 2, `Calls per ${X.UNIT}`, { anchor: 'middle', fill: T.muted, size: 10.5 }));
    out.push('<g clip-path="url(#sc)">');
    const labels = [];
    for (let e = -4; e <= 2; e++) {
      const c = 10 ** e, ya = e, yb = e + x1;
      if (yb < ymin || ya > ymax) continue;
      out.push(`<path d="M${n1(Xp(0))} ${n1(Yp(ya))}L${n1(Xp(x1))} ${n1(Yp(yb))}" stroke="${T.line}" stroke-dasharray="3 3"/>`);
      const xs = Math.max(0, ymin - ya), ys = ya + xs;
      if (xs > x1 - 0.8 || ys > ymax - 0.3) continue;
      labels.push(`<text transform="translate(${n1(Xp(xs) + 5)} ${n1(Yp(ys) - 4)}) rotate(${n1(-Math.atan2(Yp(0) - Yp(1), Xp(1) - Xp(0)) * 180 / Math.PI)})" font-family="${X.SANS}" font-size="10" fill="${T.muted}">${X.decade(c)} per call</text>`);
    }
    out.push(scatterMarks(pts,Xp,Yp,H));
    out.push('</g>', ...labels, '</svg></section>');
    return out.join('');
  }

  X.panel = { init, render, placeCard, closeCard };
  X.openCard = openCard;
})();
