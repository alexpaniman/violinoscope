// Compressed and split reports use the same chunk loader. The recording
// is immutable. Timeline reads it directly, analysis reads the projection.
(function () {
  'use strict';
  const X=window.TX, {data,meta}=X;

  // Units stay contiguous in display order. A long call tree can end a
  // chunk early, so use the recorded part numbers for both old and new files.
  const starts=[];
  for (let i=0; i<X.NU; i++) {
    const k=data.units[i].k;
    if (k===starts.length) starts.push(i);
    else if (!starts.length || k!==starts.length-1) throw Error('Nonconsecutive span data parts.');
  }
  X.chunkCount=starts.length;
  starts.push(X.NU);
  X.chunkStart=k=>starts[k];

  const chunks = new Map(), chunkLoads = new Map();
  const loadScript = (src) => new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = () => { s.remove(); resolve(); };
    s.onerror = () => { s.remove(); reject(new Error(src)); };
    document.head.appendChild(s);
  });
  X.recordedChunk = k => chunks.get(k);
  X.chunk = k => X.alignment ? X.alignment.chunk(k) : chunks.get(k);
  // A page downloaded as one file has them all in it already.
  X.loadChunk = (k) => {
    if (chunkLoads.has(k)) return chunkLoads.get(k);
    if (chunks.has(k)) return Promise.resolve(chunks.get(k));
    const embedded = document.querySelector(`script[data-chunk="${k}"]`);
    const read = async () => {
      if (embedded) {
        let text = embedded.textContent;
        if (embedded.hasAttribute('data-gzip')) {
          let bytes;
          if (Uint8Array.fromBase64) bytes = Uint8Array.fromBase64(text);
          else {
            const binary = atob(text.trim());
            bytes = new Uint8Array(binary.length);
            for (let i=0; i<binary.length; i++) bytes[i] = binary.charCodeAt(i);
          }
          text = await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
        }
        (window.EXPLORER_CHUNKS ||= {})[k] = JSON.parse(text);
        embedded.remove();
      } else if (!(window.EXPLORER_CHUNKS || {})[k]) {
        await loadScript(`data/trees-${String(k).padStart(4, '0')}.js`);
      }
    };
    const loading = read().then(async () => {
      const c = window.EXPLORER_CHUNKS?.[k];
      if (!c) throw Error('No span data was found.');
      const projected = await X.alignment.prepareChunk(k,c);
      chunks.set(k,c);
      try {
        await X.layout.indexChunk(k,projected);
      } catch (error) {
        chunks.delete(k);
        throw error;
      }
      X.emit('chunk',k);
      return c;
    }).finally(()=>chunkLoads.delete(k));
    chunkLoads.set(k,loading);
    return loading;
  };
  X.chunksLoaded = () => chunks.size;
  // Every file, one after another in the background, the open compilation's first.
  let prefetching = false, retryTimer, retryDelay = 500;
  X.prefetchChunks = async () => {
    if (prefetching) return;
    clearTimeout(retryTimer);
    prefetching = true;
    let k = 0;
    try {
      for (; k<X.chunkCount; k++) {
        if (chunks.has(k) && !chunkLoads.has(k)) continue;
        await X.loadChunk(k);
        retryDelay=500;
        await X.yieldTask();
      }
    } catch (error) {
      X.emit('loadError',{k,error});
      // Split reports may be served over an intermittent connection. Keep
      // retrying failed transfers, while allowing an immediate manual retry.
      if (!document.querySelector(`script[data-chunk="${k}"]`) && !window.EXPLORER_CHUNKS?.[k]) {
        retryTimer=setTimeout(X.prefetchChunks,retryDelay);
        retryDelay=Math.min(30000,retryDelay*2);
      }
    } finally { prefetching = false; }
  };

  // Asynchronous spans go to a track per name, as in Perfetto, in the order the data gives.
  X.TRACKS = meta.async_tracks || [];
  const trackIndex = new Map(X.TRACKS.map((t, k) => [t.name, k]));
  X.trackIndex = trackIndex;

  // Track geometry always describes the immutable recorded spans.

  const trackDepths = new Array(X.NU).fill(null);
  X.hasSpans = (unit) => chunks.has(data.units[unit].k);
  function spanTree(unit) {
    const u = data.units[unit];
    return chunks.get(u.k)?.trees[unit - starts[u.k]];
  }
  X.spanCount=unit=>(spanTree(unit)?.rows.length ?? 0)/5;
  const extents = new Array(X.NU);
  X.spanExtent = (unit) => {
    if (extents[unit]) return extents[unit];
    const tree = spanTree(unit), ms = data.units[unit].ms;
    if (!tree) return [0,ms];
    const index = tree.timeline;
    return extents[unit] = index ? [index[0]/1e6, index[1] === null ? ms : index[1]/1e6] : X.traceFlows(tree).extent;
  };
  X.mainDepthOf = (unit) => {
    const tree = spanTree(unit);
    return tree ? tree.timeline?.[2] ?? X.traceFlows(tree).mainDepth : 0;
  };
  X.trackDepthsOf = (unit) => {
    if (!trackDepths[unit] && X.hasSpans(unit)) prepareTracks(unit);
    return trackDepths[unit];
  };
  // Aggregations read compact rows without allocating an object for every occurrence.
  function readSpans(unit,recorded) {
    const u = data.units[unit], chunk = recorded ? chunks.get(u.k) : X.chunk(u.k);
    if (!chunk) return null;
    const tree = chunk.trees[unit - starts[u.k]];
    return {tree, flat:tree.rows, names:chunk.names, flow:X.traceFlows(tree), recorded};
  }
  X.rawSpans=unit=>readSpans(unit,false);
  X.recordedSpans=unit=>readSpans(unit,true);
  X.alignedRow=(i,r)=>{const u=data.units[i];return X.chunk(u.k)?.trees[i-starts[u.k]]?.rawIndex?.[r] ?? r;};
  function prepareTracks(unit) {
    const depths = new Array(X.TRACKS.length);
    const index = spanTree(unit).timeline;
    function record(track,lane,count) {
      const lanes = depths[track] ||= [];
      lanes[lane] = Math.max(lanes[lane] || 0,count);
    }
    if (index) {
      for (let j=3; j<index.length; j+=3) record(index[j],index[j+1],index[j+2]);
    } else {
      const {flat,names,flow} = X.recordedSpans(unit);
      for (const r of flow.asyncRows) {
        const offset = flow.root[r]*5;
        record(trackIndex.get(names[flat[offset]]),flat[offset+4] >>> 10,flow.depth[r]+1);
      }
    }
    trackDepths[unit] = depths;
  }
  X.eachSpan = (unit, visit) => {
    const raw = X.rawSpans(unit);
    if (!raw) return;
    const {flat:f, names, flow} = raw, s = {};
    for (let r = 0; r < f.length / 5; r++) {
      const fr = flow.root[r];
      s.derived = !!raw.tree.derived?.[r];
      s.name = names[f[r * 5]]; s.parent = f[r * 5 + 1];
      s.start = f[r * 5 + 2] / 1000; s.dur = f[r * 5 + 3] / 1000;
      s.self = flow.selfUs[r] / 1000;
      s.part = X.layout.partOfRow(unit, r); s.flowStart = !!flow.start[r];
      s.flowRoot = fr; s.flowDepth = flow.depth[r];
      s.track = fr > 0 ? trackIndex.get(raw.tree.tracks?.[fr] ?? names[f[fr * 5]]) : -1;
      s.lane = fr > 0 ? f[fr * 5 + 4] >>> 10 : -1;
      visit(s, r);
    }
  };
})();
