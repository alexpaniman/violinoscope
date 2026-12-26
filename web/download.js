// Export the current layout as an offline page or a PNG with its title and key.
(function () {
  'use strict';
  const X = window.TX;
  const { $, esc } = X;
  // The page before anything ran, to build the file from.
  const markup = document.getElementById('app').outerHTML;
  let btn, saving=false;

  function init() {
    btn = $('download');
    const choice=$('download-choice');
    btn.addEventListener('click',()=>{
      if (X.setup.busy) {X.toast('Wait for the path rules to finish applying.');return;}
      if (!X.setup.dirty) {download();return;}
      choice.returnValue='';
      choice.showModal();
    });
    choice.addEventListener('close',()=>{
      if (choice.returnValue==='current' || choice.returnValue==='apply') download(choice.returnValue==='apply');
    });
    $('range-picture').onclick=e=>rangePicture(e.shiftKey).catch(()=>X.toast('Could not save the time chart'));
    $('picture').title = 'Copy picture · Shift-click to download';
    $('picture').addEventListener('click', e => { picture(e.shiftKey).catch(() => X.toast('Couldn’t draw the picture')); });
    const ready = () => {
      btn.disabled=saving || !X.layout.ready;
      $('picture').disabled=$('range-picture').disabled=!X.layout.ready;
    };
    X.on('layout', ready);
    ready();
  }

  // Nothing in a script may end it early.
  const inScript = (s) => s.replace(/<\/(script)/gi, '<\\/$1');
  function base64(bytes) {
    if (bytes.toBase64) return bytes.toBase64();
    // Encode whole triples so padding appears only on the last piece.
    const parts=[], size=3*8192;
    for (let at=0;at<bytes.length;at+=size)
      parts.push(btoa(String.fromCharCode(...bytes.subarray(at,at+size))));
    return parts.join('');
  }
  async function build(progress) {
    const doc = { saved: new Date().toISOString(), ...(X.layouts ? X.layouts.exportState() : {unit:X.UNIT,layout:X.layout.state()}) };
    const summary = JSON.parse(X.summaryText);
    summary.meta.datasetPresets = X.report.exportState();
    summary.meta.pathMatching = X.alignment.spec;
    summary.meta.timeline = X.nav.savedOrder();
    summary.meta.slabColors = {...X.S.slabColors};
    const head = ['<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">',
      '<style>[hidden]{display:none!important}body{margin:0}</style>', `<title>${esc(document.title)}</title>`];
    for (const style of document.querySelectorAll('style[data-v]')) head.push(`<style data-v>${style.textContent}</style>`);
    const parts = [head.join('\n'), '\n</head><body>\n', markup, '\n',
      `<script>window.EXPLORER_SUMMARY=${inScript(JSON.stringify(summary))};</script>\n`,
      `<script>window.EXPLORER_LAYOUT=${inScript(JSON.stringify(doc))};</script>\n`];
    for (let k = 0; k < X.chunkCount; k++) {
      const stream = new Blob([JSON.stringify(X.recordedChunk(k))]).stream().pipeThrough(new CompressionStream('gzip'));
      const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
      parts.push(`<script type="application/octet-stream" data-chunk="${k}" data-gzip>${base64(bytes)}</script>\n`);
      progress?.(k+1,X.chunkCount);
    }
    for (const s of document.querySelectorAll('script[data-v]')) parts.push(`<script data-v="${esc(s.dataset.v)}">${inScript(s.text)}</script>\n`);
    parts.push('</body></html>\n');
    return new Blob(parts, { type: 'text/html' });
  }

  const fileName = (ext) => `${(X.meta.title || X.UNIT).replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'violinoscope'}.${ext}`;
  async function download(applyDraft=false) {
    if (!X.layout.ready || saving) return;
    btn.disabled=saving=true;
    btn.setAttribute('aria-busy','true');
    let updated=performance.now();
    try {
      if (applyDraft) {
        X.toast('Applying the path rules…');
        if (!await X.setup.apply()) {
          X.go('setup');
          X.toast('Could not apply the rules. Check Setup before downloading.');
          return;
        }
      }
      X.toast('Preparing the offline report…');
      const report=await build((done,total)=>{
        if (performance.now()-updated<500) return;
        updated=performance.now();
        X.toast('Preparing the offline report · '+Math.floor(100*done/total)+'%');
      });
      await save(report,fileName('html'));
      X.toast('Offline report ready.');
    } catch (error) {
      X.toast('Could not download the report. '+error.message);
    } finally {
      saving=false;btn.disabled=!X.layout.ready;btn.removeAttribute('aria-busy');
    }
  }

  // The layers use screen coordinates. Reserve the measured legend height
  // before clipping the plot so wrapped names stay above the data.
  async function picture(downloadFile = false) {
    const G = X.violins.G;
    if (!G || !X.layout.ready) return;
    const box=$('violins').getBoundingClientRect(), T=X.T, k=3;
    const top=X.contentTop()-4, W=Math.round(X.violins.zoomed ? box.width : Math.min(box.width,G.END+52));
    const stat=$('v-stat').selectedOptions[0].text, scale=$('v-scale').selectedOptions[0].text;
    const header=figureHeader(W,X.meta.title || X.UNIT,[stat,scale]);
    const HEAD=header.height, H=Math.round(box.height-top+HEAD);
    const canvas = document.createElement('canvas');
    canvas.width = W * k;
    canvas.height = H * k;
    const ctx = canvas.getContext('2d');
    ctx.scale(k, k);
    ctx.fillStyle = T.bg;
    ctx.fillRect(0, 0, W, H);
    X.violins.finishDots();
    const layers = ['v-under', 'v-dots', 'v-over', 'v-heat'].map((id) => $(id));
    const images = await Promise.all(layers.map((el) => (el.tagName.toLowerCase() === 'svg' ? svgImage(el) : null)));
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, HEAD, W, H - HEAD);
    ctx.clip();
    X.violins.redrawDots();
    layers.forEach((el, j) => {
      const r = el.getBoundingClientRect();
      ctx.drawImage(images[j] || el, r.left - box.left, r.top - box.top - top + HEAD, r.width, r.height);
    });
    // Factors are HTML controls above the SVG layers. Draw their visible labels into the exported image too.
    for (const pill of $('v-factors').querySelectorAll('[data-pill]')) {
      const r = pill.getBoundingClientRect(), style = getComputedStyle(pill);
      const x = r.left-box.left, y = r.top-box.top-top+HEAD;
      ctx.fillStyle=style.backgroundColor;ctx.strokeStyle=style.borderColor;ctx.lineWidth=1;
      ctx.beginPath();ctx.roundRect(x,y,r.width,r.height,Math.min(r.height/2,8));ctx.fill();ctx.stroke();
      ctx.fillStyle=style.color;ctx.font=style.font || `500 12px ${X.SANS}`;ctx.textAlign='center';ctx.textBaseline='middle';
      ctx.fillText(pill.textContent,x+r.width/2,y+r.height/2);
    }
    ctx.restore();
    header.draw(ctx);
    await savePicture(canvas,downloadFile,'picture',fileName('png'));
  }

  async function rangePicture(downloadFile) {
    const svg=$('range-svg'), rect=svg.getBoundingClientRect();
    if(!X.layout.ready || !rect.width || !rect.height)return;
    const canvas=document.createElement('canvas'), margin=12, scale=3;
    const w=Math.ceil(rect.width)+2*margin, header=figureHeader(w,X.UNIT+' time');
    const h=Math.ceil(rect.height)+header.height+margin;
    canvas.width=w*scale;canvas.height=h*scale;
    const ctx=canvas.getContext('2d');
    ctx.scale(scale,scale);ctx.fillStyle=X.T.surface;ctx.fillRect(0,0,w,h);
    header.draw(ctx);
    ctx.drawImage(await svgImage(svg),margin,header.height,rect.width,rect.height);
    await savePicture(canvas,downloadFile,'range-picture',X.UNIT+' time.png');
  }

  async function savePicture(canvas,downloadFile,button,name) {
    const blob = await new Promise((resolve) => canvas.toBlob(resolve,'image/png'));
    if (!blob) throw Error('Could not encode the image.');
    if (!downloadFile && navigator.clipboard?.write && window.ClipboardItem) try {
      await navigator.clipboard.write([new ClipboardItem({'image/png':blob})]);X.copied($(button));return;
    } catch (_) { /* File URLs and browser permissions may prevent clipboard access. */ }
    await save(blob,name);
  }
  function svgImage(el) {
    const r = el.getBoundingClientRect(), copy = el.cloneNode(true);
    copy.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    copy.setAttribute('width', String(r.width));
    copy.setAttribute('height', String(r.height));
    // Span paths in its attributes hold control characters, which XML does not allow.
    const text = new XMLSerializer().serializeToString(copy).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
    const url = URL.createObjectURL(new Blob([text], { type: 'image/svg+xml' }));
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('svg')); };
      img.src = url;
    });
  }
  function figureHeader(width,title,details=[]) {
    const {S,T}=X, pad=14, items=[];
    let x=pad, y=18;
    function add(label,size,weight,color,role) {
      const icon=role ? 15 : 0;
      const text=X.fitText(label,size,weight,width-2*pad-icon);
      const w=X.textWidth(text,size,weight)+icon;
      if (x>pad && x+w>width-pad) {x=pad;y+=21;}
      items.push({text,size,weight,color,role,x,y,icon});
      x+=w+18;
    }
    add(title,14,600,T.ink);
    for (const {id} of X.report.groups()) {
      const role=S.side[id];
      if (role && role!=='off') add(X.groupName(id),12.5,400,T[X.sideKey(id)],role);
    }
    if (S.range) details.push($('range-value').textContent);
    if (X.scenarioOn()) details.push('What-if');
    if (details.length) add(details.join(' · '),12,400,T.muted);
    function draw(ctx) {
      ctx.textBaseline='middle';
      for (const {text,size,weight,color,role,x,y,icon} of items) {
        if (role) {
          ctx.beginPath();ctx.fillStyle=ctx.strokeStyle=color;ctx.lineWidth=1.5;
          if (role==='marker') {
            ctx.moveTo(x+5,y-4.5);ctx.lineTo(x+9.5,y);ctx.lineTo(x+5,y+4.5);ctx.lineTo(x+.5,y);ctx.closePath();
          } else {
            const start=role.startsWith('left') ? Math.PI/2 : -Math.PI/2;
            ctx.arc(x+5,y,4.5,start,start+Math.PI);
          }
          if (role==='left' || role==='right') ctx.fill();else ctx.stroke();
        }
        ctx.fillStyle=role ? T.ink : color;
        ctx.font=`${weight} ${size}px ${X.SANS}`;
        ctx.fillText(text,x+icon,y);
      }
    }
    return {height:y+18,draw};
  }

  async function save(blob, name) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  }

  X.copied=button=>{if(!button)return;const original=button.innerHTML,title=button.title;button.innerHTML='✓';button.title='Copied';setTimeout(()=>{button.innerHTML=original;button.title=title;},1400);};
  X.download = { init, build, picture, save };
})();
