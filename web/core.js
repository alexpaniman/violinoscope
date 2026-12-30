// Report state, shared formatting, colors, canvas geometry and view events.
(function () {
  'use strict';
  const R = window.ExplorerRender, M = window.ExplorerModel;
  // Split reports load summary.js directly from the data directory.
  const embedded=document.getElementById('recording-summary');
  if (embedded) {
    window.EXPLORER_SUMMARY=JSON.parse(embedded.textContent);
    embedded.remove();
  }
  const data = M.load(window.EXPLORER_SUMMARY);
  const meta = data.meta;
  const X = window.TX = { R, M, data, meta };

  // An opaque HTTP origin is typical of a sandboxed preview. Local HTML
  // can also have a null origin and must retain normal file downloads.
  X.preview=window.origin==='null' && /^https?:$/.test(location.protocol);
  let storageWarning=false;
  X.storeLocal=(key,value,quiet=false)=>{
    try { localStorage.setItem(key,JSON.stringify(value)); }
    catch (_) {
      if (quiet || storageWarning) return;
      storageWarning=true;
      X.toast(X.preview ? 'Edits last only in this preview. Open the original HTML locally to save changes.' :
        'Browser storage unavailable. Download the HTML to keep your changes.');
    }
  };

  // Coalesce paint requests from scroll and resize observers in every view.
  const scheduled = new Set();
  X.schedule = fn => {
    if (scheduled.has(fn)) return;
    scheduled.add(fn);
    requestAnimationFrame(() => { scheduled.delete(fn); fn(); });
  };

  X.SANS = "'IBM Plex Sans', system-ui, -apple-system, 'Segoe UI', sans-serif";
  X.visibilityIcon = (hide = false) => X.icon(hide ? 'eye-off' : 'eye',14);

  X.NU = data.units.length;
  // What one unit is: the name of its span. "6,576 Compile query spans".
  X.UNIT = meta.unit || 'Unit';
  X.timeViewTitle = meta.sampled_cpu ? 'Samples' : 'Timeline';
  X.recordingHint = meta.sampled_cpu ? 'The Samples tab keeps the recorded stacks.' : 'Timeline keeps the original calls.';
  X.nUnits = (n) => `${X.fmtInt(n)} ${X.UNIT} ${n === 1 ? 'span' : 'spans'}`;
  X.STOPS = [0, 0.1, 0.25, 0.5, 0.75, 1, 1.5, 2, 3];
  const NAMES = new Map(Object.entries(meta.names || {}));

  // ---------------------------------------------------------------------------------------------------------
  // Formatting.

  X.$ = (id) => document.getElementById(id);
  X.esc = (s) => String(s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  X.highlightMatch = (name, query) => {
    if (!query) return X.esc(name);
    const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),'giu');
    let html = '', start = 0;
    for (const match of name.matchAll(pattern)) {
      html += X.esc(name.slice(start,match.index))+'<mark>'+X.esc(match[0])+'</mark>';
      start = match.index+match[0].length;
    }
    return html+X.esc(name.slice(start));
  };
  const clamp = X.clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  X.n1 = (v) => (Math.round(v * 10) / 10).toString();
  const datasetColors = new Map((meta.report?.inputs || []).map(input => [input.id,input.color?.toLowerCase()]));
  const requestedColors = new Set(datasetColors.values());
  const displayNames = new Map(data.groups.map(({id}) => [id, NAMES.get(id) || id]));
  // Older manifests can reuse a short name. Resolve only the conflicting names.
  for (;;) {
    const counts = new Map();
    for (const name of displayNames.values()) counts.set(name,(counts.get(name) || 0) + 1);
    let changed = false;
    for (const [id,name] of displayNames) {
      if (id !== name && counts.get(name) > 1) {
        displayNames.set(id,id);
        changed = true;
      }
    }
    if (!changed) break;
  }
  X.groupName = id => displayNames.get(id) || NAMES.get(id) || id;
  X.fmtInt = (n) => n.toLocaleString('en-US');
  X.compactInt = new Intl.NumberFormat('en-US',{notation:'compact'}).format;
  X.fmtMs = (v) => (!Number.isFinite(v) ? '–' : v >= 1000 ? `${X.round3(v / 1000)} s` : `${M.msLabel(v)} ms`);
  // A sum over many units: minutes and hours past a minute.
  X.fmtTotal = (ms) => (!Number.isFinite(ms) ? '–' : ms < 60000 ? X.fmtMs(ms) : ms < 3.6e6 ? `${(ms / 60000).toFixed(1)} min` : `${(ms / 3.6e6).toFixed(1)} h`);
  X.fmtUs = (ms) => (!Number.isFinite(ms) ? '–' : ms >= 1 ? X.fmtTotal(ms) : ms >= 0.01 ? `${Math.round(ms * 1000)} µs` : `${Number((ms * 1000).toPrecision(2))} µs`);
  X.decade = v => v>=1000 ? X.round3(v/1000)+' s' : v>=1 ? v+' ms' : X.round3(v*1000)+' µs';
  X.fmtPct = (v) => (Number.isFinite(v) ? `${M.pctLabel(v)}%` : '–');
  X.fmtFactor = (f) => `×${X.round3(f)}`;
  X.round3 = (v) => Number(v.toPrecision(3));
  X.median = arr => R.quantile(Float64Array.from(arr).sort(), .5);
  X.niceStep = (span, count) => {
    const raw = span / count, p = 10 ** Math.floor(Math.log10(raw));
    return [1, 2, 2.5, 5, 10].map((m) => m * p).find((s) => s >= raw) || 10 * p;
  };
  // Count from the first aligned value, without accumulated drift. At far
  // zoom levels a step may be smaller than one representable clock increment.
  X.gridTicks = function* (lo,hi,step,origin=0) {
    if (!(step>0) || !Number.isFinite(hi) || !(lo<=hi)) return;
    const first = origin + Math.ceil((lo-origin)/step) * step;
    let previous = -Infinity;
    for (let i=0; ; i++) {
      const value = first + i*step;
      if (!(value>previous && value<=hi)) return;
      if (value>=lo) yield value;
      previous = value;
    }
  };
  // Axis labels retain the step's precision even far into a long recording.
  X.decimals = step => {
    for (let n=0;n<9;n++) {
      const scaled=step*10**n;
      if (scaled>=.5 && Math.abs(scaled-Math.round(scaled))<1e-6) return n;
    }
    return 9;
  };
  X.fmtSpan = (ms, step) => {
    if (Math.abs(ms) < 1e-9) return '0';
    if (ms<0) return '−'+X.fmtSpan(-ms,step);
    if (ms >= 60000) {
      const n = X.decimals(step/1000), seconds = Number((ms / 1000).toFixed(n)), m = Math.floor(seconds / 60);
      return `${m}:${(seconds - m * 60).toFixed(n).padStart(n ? n + 3 : 2, '0')}`;
    }
    const scale = Math.abs(ms) >= 1000 || step >= 1000 ? 1000 : Math.abs(ms) >= 1 || step >= 1 ? 1 : .001;
    return `${(ms / scale).toFixed(X.decimals(step/scale))} ${scale === 1000 ? 's' : scale === 1 ? 'ms' : 'µs'}`;
  };

  // ---------------------------------------------------------------------------------------------------------
  // State. The selection is one compilation or none; the compile-time range and the legend choose what is in view.

  const S = X.S = {
    // The tab and each tab's mode; view is what they put on screen: violins, flame (the flame chart by time or the
    // flame graph, heavy), timeline (the waterfall) or spans (the table, as a list or a tree).
    tab: 'violins', tl: 'chart', phaseView: 'violins', prof: 'flame', view: 'violins', mode: 'share', linear: false, flame: 'time',
    timeline: M.initialTimeline(meta, data.units),
    slabColors: {
      timeline: meta.slabColors?.timeline === 'slab' ? 'slab' : 'through',
      profile: meta.slabColors?.profile === 'through' ? 'through' : 'slab',
    },
    side: Object.create(null), compareFlame: false, range: null, factors: new Map(),
    sel: null, card: null, hover: null, hoverCol: null,
    sort: { key: 'self', dir: -1 }, name: null, namePath: null, profileRoot: null,
    tableTree: false, treeOpen: new Map(), treeLevel: 2,
    spansQuery: '', phaseQuery: '', pathQuery: '',
  };
  X.readView = () => ({mode:S.mode, ...(S.stat === 'median' ? {} : {stat:S.stat}), linear:S.linear, range:S.range, axisMs:S.axisMs || null});
  X.applyView = (view={}) => Object.assign(S,{mode:'share',stat:'median',linear:false,range:null,axisMs:null},view);
  X.applyView(window.EXPLORER_LAYOUT?.view);
  {
    const right = new Set(meta.right || []), left = new Set(meta.left || []);
    if (!left.size) {
      const largest = data.groups.find(g => !right.has(g.id));
      if (largest) left.add(largest.id);
    }
    for (const g of data.groups) {
      const side = left.has(g.id) ? 'left' : !right.size || right.has(g.id) ? 'right' : g.units.length <= 5 ? 'extra' : 'off';
      S.side[g.id] = side;
    }
  }
  X.included = (g) => S.side[g] !== 'off';
  X.unitVisible = u => X.included(u.g) && (!S.range || (u.ms>=S.range[0] && u.ms<=S.range[1]));
  X.sideNames = (side, name=X.groupName) => X.report.groups().filter((g) => S.side[g.id] === side).map((g) => name(g.id)).join(' + ');
  X.sideKey = (g) => (S.side[g] === 'left' || S.side[g] === 'right' ? S.side[g] : `dataset:${g}`);

  // Read-only lists in recording order. Every view shares the same role
  // and duration criteria. Only the duration histogram ignores the range.
  X.viewKey = () => JSON.stringify([S.side,S.range]);
  let visible, unfiltered;
  X.unitsInView = (withRange) => {
    const range=withRange && S.range, key=range ? X.viewKey() : JSON.stringify(S.side);
    const previous=range ? visible : unfiltered;
    if (previous?.key===key) return previous;
    const units=[], left=[], right=[], extras=new Map();
    for (const {id} of X.report.groups()) if (S.side[id]==='extra') extras.set(id,[]);
    const groups=new Set(), counts=new Map();
    let totalMs=0;
    data.units.forEach((u, i) => {
      if (range && (u.ms<range[0] || u.ms>range[1])) return;
      counts.set(u.g,(counts.get(u.g)||0)+1);
      const side = S.side[u.g];
      if (side==='off') return;
      units.push(i);
      groups.add(u.g);
      totalMs+=u.ms;
      if (side === 'left') left.push(i);
      else if (side === 'right') right.push(i);
      else extras.get(u.g).push(i);
    });
    // A view that can only draw a single aggregate must not blend unrelated
    // recordings into the comparison. A lone Extra can stand on its own.
    const hasSides=Object.values(S.side).some(r=>r==='left' || r==='right');
    const primary=extras.size && (hasSides || extras.size>1) ? units.filter(i=>S.side[data.units[i].g]!=='extra') : units;
    const profile=primary===units ? {key,units,groups,totalMs} : {
      key,units:primary,groups:new Set([...groups].filter(id=>!extras.has(id))),
      totalMs:primary.reduce((sum,i)=>sum+data.units[i].ms,0)
    };
    const result={key,units,left,right,extras,profile,groups,counts,totalMs};
    if (range) visible=result; else unfiltered=result;
    return result;
  };
  X.allInView = () => X.unitsInView(true).units;
  // A selected Extra opens its own profile. In particular Spans must
  // include calls unique to that recording, even with no main sides.
  let extraProfile;
  X.profileScope = () => {
    const view=X.unitsInView(true), id=data.units[S.sel]?.g;
    const units=view.extras.get(id);
    if (!units || units===view.profile.units) return view.profile;
    if (extraProfile?.units!==units) {
      extraProfile={key:JSON.stringify([view.key,id]),units,groups:new Set([id]),
        totalMs:units.reduce((sum,i)=>sum+data.units[i].ms,0)};
    }
    return extraProfile;
  };

  // ---------------------------------------------------------------------------------------------------------
  // Colours.

  const phasePalette = {
    light: {teal:'#009482',violet:'#7158d6',gold:'#bf8500',rose:'#d84277',olive:'#789621',cyan:'#1579c3',mauve:'#af49ba',coral:'#de602a'},
    dark: {teal:'#35c6a6',violet:'#a091ff',gold:'#f8c451',rose:'#f575a1',olive:'#aace56',cyan:'#60b8ff',mauve:'#d77add',coral:'#ff9260'}
  };
  X.T = null;
  let tokenColumns;
  X.tokens = () => {
    const cs = getComputedStyle(document.documentElement);
    const t = {};
    for (const k of ['bg', 'surface', 'raised', 'ink', 'muted', 'faint', 'grid', 'band', 'line', 'edge', 'left', 'right', 'm0', 'm1', 'm2', 'm3', 'sel']) {
      t[k] = cs.getPropertyValue(`--${k}`).trim();
    }
    t.scheme = cs.getPropertyValue('--scheme').trim() === 'dark' ? 'dark' : 'light';
    t.flameRoot = cs.getPropertyValue('--flame-root').trim();
    // Theme identity keys the cached overview. A render that only changes
    // the viewport or a selection must not repaint every unit in the strip.
    if (X.T && tokenColumns===data.columns && Object.keys(t).every(k=>t[k]===X.T[k])) return X.T;
    const used = new Set([t.left,t.right].map(c=>c.toLowerCase()));
    // Allocate accents in identity order, independent of the active preset or legend order.
    for (const {id} of [...data.groups].sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0)) {
      const preferred = datasetColors.get(id)?.toLowerCase();
      if (preferred && !used.has(preferred)) {
        t['dataset:'+id]=preferred; used.add(preferred); continue;
      }
      const accent=[t.m0,t.m1,t.m2,t.m3].find(color=>!used.has(color) &&
        !requestedColors.has(color));
      if (accent) { t['dataset:'+id]=accent; used.add(accent); continue; }
      // Derive an additional accent from the stable dataset ID.
      let hash = 2166136261;
      for (const ch of id) hash = Math.imul(hash ^ ch.codePointAt(0), 16777619);
      const hue = (hash >>> 0) * 0.61803398875 % 1;
      const light = t.scheme === 'dark' ? 0.69 : 0.41;
      const channel = n => {
        const k = (n + hue * 12) % 12;
        const v = light - 0.72 * Math.min(light, 1-light) * Math.max(-1, Math.min(k-3,9-k,1));
        return Math.round(255*v).toString(16).padStart(2,'0');
      };
      let color='#'+[0,8,4].map(channel).join('');
      while(used.has(color)) color='#'+((parseInt(color.slice(1),16)+0x619b35)&0xffffff).toString(16).padStart(6,'0');
      t['dataset:'+id]=color; used.add(color);
    }
    t.phasePalette = phasePalette[t.scheme];
    t.unowned = t.scheme === 'dark' ? '#3a3f47' : '#d9dde3';
    t.cols = data.columns.map(c => t.phasePalette[c.family] || t.unowned);

    tokenColumns=data.columns;
    X.T = t;
    return t;
  };
  X.rgb = (hex) => {
    const c = hex.replace('#', '');
    return [parseInt(c.slice(0, 2), 16), parseInt(c.slice(2, 4), 16), parseInt(c.slice(4, 6), 16)];
  };
  // The colour of a part of the partition, softened toward the surface so stacks of them read lightly.

  // A colour moved a share t of the way to another.
  X.mix = (a, b, t) => {
    const p = X.rgb(a), q = X.rgb(b);
    return `#${p.map((v, k) => Math.round(v + (q[k] - v) * t).toString(16).padStart(2, '0')).join('')}`;
  };
  // Choose the higher contrast ink from linear-light relative luminance.
  X.inkOn = hex => {
    const [r,g,b] = X.rgb(hex).map(v => v<=10 ? v/3294.6 : ((v/255+.055)/1.055)**2.4);
    const luminance=.2126*r+.7152*g+.0722*b;
    return luminance<.179 ? '#ffffff' : luminance<.224 ? '#000000' : '#171a20';
  };

  // ---------------------------------------------------------------------------------------------------------
  // Text.

  const measure = document.createElement('canvas').getContext('2d');
  const textWidths = new Map();
  document.fonts?.addEventListener('loadingdone',()=>textWidths.clear());
  X.textWidth = (s, size, weight) => {
    const font = `${weight} ${size}px ${X.SANS}`, key = font+'\n'+s;
    let width = textWidths.get(key);
    if (width === undefined) {
      measure.font=font; width=measure.measureText(s).width;
      if (textWidths.size>=16000) textWidths.delete(textWidths.keys().next().value);
      textWidths.set(key,width);
    }
    return width;
  };
  X.fitText = (s, size, weight, room) => {
    if (X.textWidth(s, size, weight) <= room) return s;
    let lo = 0, hi = s.length;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (X.textWidth(s.slice(0, m) + '…', size, weight) <= room) lo = m; else hi = m - 1; }
    return lo >= 2 ? s.slice(0, lo) + '…' : '';
  };
  X.txt = (x, y, s, o) => `<text x="${X.n1(x)}" y="${X.n1(y)}"${o.anchor ? ` text-anchor="${o.anchor}"` : ''}${o.base ? ` dominant-baseline="${o.base}"` : ''}`
    + ` font-family="${X.SANS}" font-size="${o.size || 11.5}"${o.weight ? ` font-weight="${o.weight}"` : ''} fill="${o.fill}"`
    + `${o.tabular ? ' style="font-variant-numeric:tabular-nums"' : ''}${o.extra || ''}>${X.esc(s)}</text>`;

  // The part of a layer w × h CSS px in size that is on screen, and how many device pixels a CSS pixel takes there:
  // the screen's density, times the pinch zoom when zoomed in. Canvases cover just that part at that density, so
  // they stay as sharp as the SVG around them however far one zooms, at the cost of a full screen of pixels.
  // A layer the page zooms itself (zoom: {z, x, y}, a layer point p showing at (x, y) + z·p in el) counts that too.
  X.layerView = (el, w, h, zoom) => {
    const dpr = window.devicePixelRatio || 1, vv = window.visualViewport;
    const k = vv && vv.scale > 1.01 ? Math.min(vv.scale, 8) : 1, z = zoom ? zoom.z : 1;
    if (k === 1 && z === 1 && (!zoom || (!zoom.x && !zoom.y && w<=el.clientWidth && h<=el.clientHeight))) return { x: 0, y: 0, w, h, s: dpr };
    // What shows of el, with a fifth of it to spare on each side, so a small pan shows no edge before the redraw.
    const r = el.getBoundingClientRect();
    let a = 0, b = 0, c = r.width, d = r.height;
    if (k > 1) { a = vv.offsetLeft - r.left; b = vv.offsetTop - r.top; c = a + vv.width; d = b + vv.height; }
    const mx = (c - a) * 0.2, my = (d - b) * 0.2, zx = zoom ? zoom.x : 0, zy = zoom ? zoom.y : 0;
    const x0 = clamp(Math.floor((a - mx - zx) / z), 0, w), y0 = clamp(Math.floor((b - my - zy) / z), 0, h);
    const x1 = clamp(Math.ceil((c + mx - zx) / z), 0, w), y1 = clamp(Math.ceil((d + my - zy) / z), 0, h);
    return { x: x0, y: y0, w: Math.max(1, x1 - x0), h: Math.max(1, y1 - y0), s: dpr * k * z, z, zx, zy };
  };
  // Dense charts, their overview strips, and CPU-written scanlines share
  // one raster path. Uploading each scanline or accelerating thousands of
  // tiny fills on a software GPU can stall an otherwise cheap zoom.
  X.chartContext = canvas => canvas.getContext('2d',{willReadFrequently:true});
  // A canvas over that part of its layer, placed where the zoom shows it; draw on it in layer coordinates after
  // ctx.setTransform(...X.toView(view)).
  X.fitCanvas = (canvas, w, h, view) => {
    const v = view || { x: 0, y: 0, w, h, s: window.devicePixelRatio || 1 }, z = v.z || 1;
    const W = Math.max(1, Math.round(v.w * v.s)), H = Math.max(1, Math.round(v.h * v.s));
    if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
    canvas.style.width = `${v.w * z}px`;
    canvas.style.height = `${v.h * z}px`;
    const tx = (v.zx || 0) + v.x * z, ty = (v.zy || 0) + v.y * z;
    canvas.style.transform = tx || ty ? `translate(${tx}px, ${ty}px)` : '';
    return v;
  };
  X.toView = (v) => [v.s, 0, 0, v.s, -v.x * v.s, -v.y * v.s];

  // ---------------------------------------------------------------------------------------------------------
  // A tiny event bus between views.

  const handlers = new Map();
  X.on = (e, f) => { if (!handlers.has(e)) handlers.set(e, []); handlers.get(e).push(f); };
  X.emit = (e, arg) => { for (const f of handlers.get(e) || []) f(arg); };
})();
