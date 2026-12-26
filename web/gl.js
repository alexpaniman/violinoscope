// Dots on the GPU: each point has a position to glide from and one to glide to, a colour and a size; a negative
// size draws a hollow diamond, for a group of a single compilation. Drawn at the screen's pixel density, so they stay sharp at any zoom. Falls back to a 2D canvas.
(function () {
  'use strict';
  const X = window.TX;

  const VS = `
    attribute vec2 a_from;
    attribute vec2 a_to;
    attribute vec4 a_color;
    attribute float a_size;
    uniform vec2 u_res;
    uniform vec2 u_off;
    uniform float u_t;
    uniform float u_dpr;
    varying vec4 v_color;
    varying float v_px;
    varying float v_ring;
    varying float v_ringw;
    void main() {
      vec2 p = mix(a_from, a_to, u_t) - u_off;
      v_ringw = 1.6 * u_dpr;
      gl_Position = vec4(p.x / u_res.x * 2.0 - 1.0, 1.0 - p.y / u_res.y * 2.0, 0.0, 1.0);
      v_ring = a_size < 0.0 ? 1.0 : 0.0;
      v_px = abs(a_size) * u_dpr + 1.0;
      gl_PointSize = v_px;
      v_color = a_color;
    }`;
  const FS = `
    precision mediump float;
    varying vec4 v_color;
    varying float v_px;
    varying float v_ring;
    varying float v_ringw;
    void main() {
      vec2 q = abs(gl_PointCoord - 0.5) * v_px;
      float r = v_px * 0.5 - 0.5;
      float a;
      if (v_ring > 0.5) {
        // How far inside the diamond's edge, square to it.
        float e = (r - q.x - q.y) * 0.7071;
        a = clamp(e + 0.5, 0.0, 1.0) * clamp(v_ringw - e + 0.5, 0.0, 1.0);
      } else {
        a = clamp(r - length(q) + 0.5, 0.0, 1.0);
      }
      a *= v_color.a;
      if (a <= 0.003) discard;
      gl_FragColor = vec4(v_color.rgb * a, a);
    }`;

  function compile(gl, type, src) {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    return s;
  }

  // Match the shader's coverage and source-over blending. The horizontal
  // bounds of each column skip whole runs of points outside this tile.
  function* tile(ctx,state,colors,sizes,left,top,w,h) {
    const {view:v,to}=state, scale=v.s, dotScale=scale*(v.mark || 1);
    const image=ctx.createImageData(w,h), data=image.data;
    const clamp=a=>Math.min(1,Math.max(0,a));
    let remaining=8192;
    for (const run of state.runs) {
      const pad=run.radius*dotScale+1;
      if (run.right*scale+pad<left || run.left*scale-pad>left+w) continue;
      for (let begin=run.start;begin<run.end;) {
        const end=Math.min(run.end,begin+remaining);
        plot(begin,end);
        remaining-=end-begin;
        begin=end;
        if (!remaining) {
          yield;
          // A pan, resize or another edit owns the canvas now. Never
          // publish an old tile over the newer viewport.
          if (state.view!==v || state.to!==to) return;
          remaining=8192;
        }
      }
    }
    return image;
    function plot(start,end) {
      for (let i=start; i<end; i++) {
        const k=4*i;
        if (!colors[k+3]) continue;
        const x=to[2*i]*scale-left-.5, y=to[2*i+1]*scale-top-.5;
        const r=Math.abs(sizes[i])*dotScale/2, R=r+.5;
        if (x+R<0 || y+R<0 || x-R>=w || y-R>=h) continue;
        const x0=Math.max(0,Math.ceil(x-R)), x1=Math.min(w-1,Math.floor(x+R));
        const y0=Math.max(0,Math.ceil(y-R)), y1=Math.min(h-1,Math.floor(y+R));
        for (let py=y0; py<=y1; py++) {
          const dy=py-y;
          for (let px=x0; px<=x1; px++) {
            const dx=px-x;
            let coverage;
            if (sizes[i]<0) {
              const edge=(r-Math.abs(dx)-Math.abs(dy))*Math.SQRT1_2;
              coverage=clamp(edge+.5)*clamp(1.6*dotScale-edge+.5);
            } else coverage=clamp(R-Math.sqrt(dx*dx+dy*dy));
            const alpha=colors[k+3]*coverage;
            if (alpha<=.765) continue;
            const j=4*(py*w+px), behind=data[j+3]*(1-alpha/255), sum=alpha+behind;
            if (!behind) {
              data[j]=colors[k];data[j+1]=colors[k+1];data[j+2]=colors[k+2];
            } else if (data[j]!==colors[k] || data[j+1]!==colors[k+1] || data[j+2]!==colors[k+2]) {
              for (let c=0;c<3;c++) data[j+c]=(colors[k+c]*alpha+data[j+c]*behind)/sum;
            }
            data[j+3]=sum;
          }
        }
      }
    }
  }

  // Pan on an integer device-pixel grid. Only rasterize newly revealed
  // tiles. Keep at most 32 MiB for one cloud at one scale, independently
  // of the size of the full chart. Clip to the actual plot at the edges.
  const TILE=512;
  function* raster(ctx,state,colors,sizes) {
    const {view:v,clip}=state, s=v.s;
    const x0=Math.round(v.x*s), y0=Math.round(v.y*s);
    const x1=Math.floor(clip.x*s), x2=Math.ceil((clip.x+clip.w)*s);
    const y1=Math.floor(clip.y*s), y2=Math.ceil((clip.y+clip.h)*s);
    const right=Math.min(x2,x0+ctx.canvas.width), bottom=Math.min(y2,y0+ctx.canvas.height);
    const first=(origin,start)=>start+Math.max(0,Math.floor((origin-start)/TILE))*TILE;
    const left=first(x0,x1), top=first(y0,y1);
    if (state.cache?.s!==s || state.cache?.mark!==v.mark)
      state.cache={s,mark:v.mark,images:new Map()};
    const {images}=state.cache;
    for (let y=top;y<bottom;y+=TILE) for (let x=left;x<right;x+=TILE) {
      const key=x+','+y;
      let image=images.get(key);
      if (image) images.delete(key);
      else {
        image=yield* tile(ctx,state,colors,sizes,x,y,Math.min(x2-x,TILE),Math.min(y2-y,TILE));
        if (!image) return;
        yield;
        if (state.view!==v || state.cache?.images!==images) return;
      }
      if (images.size>=32) images.delete(images.keys().next().value);
      images.set(key,image);
      ctx.putImageData(image,x-x0,y-y0);
    }
  }

  X.Points = function (canvas) {
    const state = { n: 0, from: null, to: null, t: 1, view: { x: 0, y: 0, w: 1, h: 1, s: 1 }, clip: null, anim: 0 };
    let triedGPU=false;
    let gl, ctx, prog, loc, bufFrom, bufTo, bufColor, bufSize, colors, sizes;
    function replaceCanvas() {
      // A canvas keeps the first context type it gave out.
      const copy=canvas.cloneNode(false);
      canvas.replaceWith(copy);
      canvas=copy;
    }
    function fallback() {
      if (gl) { replaceCanvas(); gl=null; }
      ctx=canvas.getContext('2d',{willReadFrequently:true});
    }
    function initialize() {
      // Loading and small dot clouds need no GPU setup. Software WebGL can
      // block the compositor for hundreds of milliseconds on every change.
      if (state.n < 4096) { fallback(); return; }
      triedGPU=true;
      if (ctx) { replaceCanvas(); ctx=null; }
      try {
        gl=canvas.getContext('webgl',{antialias:false,premultipliedAlpha:true,alpha:true,failIfMajorPerformanceCaveat:true});
        if (!gl) { fallback(); return; }
        const info=gl.getExtension('WEBGL_debug_renderer_info');
        if (info && /swiftshader|llvmpipe|software/i.test(gl.getParameter(info.UNMASKED_RENDERER_WEBGL))) {
          fallback();
          return;
        }
        prog = gl.createProgram();
        gl.attachShader(prog, compile(gl, gl.VERTEX_SHADER, VS));
        gl.attachShader(prog, compile(gl, gl.FRAGMENT_SHADER, FS));
        gl.linkProgram(prog);
        if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
        loc = {
          from: gl.getAttribLocation(prog, 'a_from'), to: gl.getAttribLocation(prog, 'a_to'),
          color: gl.getAttribLocation(prog, 'a_color'), size: gl.getAttribLocation(prog, 'a_size'),
          res: gl.getUniformLocation(prog, 'u_res'), off: gl.getUniformLocation(prog, 'u_off'), t: gl.getUniformLocation(prog, 'u_t'),
          dpr: gl.getUniformLocation(prog, 'u_dpr'),
        };
        bufFrom = gl.createBuffer(); bufTo = gl.createBuffer(); bufColor = gl.createBuffer(); bufSize = gl.createBuffer();
        canvas.addEventListener('webglcontextlost',()=>{
          cancelAnimationFrame(state.anim);
          fallback(); state.t=1; draw();
        },{once:true});
      } catch (e) { console.warn('Drawing dots without WebGL:', e.message); fallback(); }
    }

    function upload(buf, arr) { gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.bufferData(gl.ARRAY_BUFFER, arr, gl.STATIC_DRAW); }
    function attrib(buf, l, size, type, norm) {
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.enableVertexAttribArray(l);
      gl.vertexAttribPointer(l, size, type, norm, 0, 0);
    }

    function draw(staged=false) {
      const { n, clip } = state, v = state.view, dpr = v.s;
      if (gl) {
        gl.viewport(0, 0, canvas.width, canvas.height);
        gl.disable(gl.SCISSOR_TEST);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        if (!n) return;
        if (clip) {
          gl.enable(gl.SCISSOR_TEST);
          gl.scissor(Math.floor((clip.x - v.x) * dpr), Math.floor((v.y + v.h - clip.y - clip.h) * dpr), Math.ceil(clip.w * dpr), Math.ceil(clip.h * dpr));
        }
        gl.useProgram(prog);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        attrib(state.from===state.to ? bufTo : bufFrom, loc.from, 2, gl.FLOAT, false);
        attrib(bufTo, loc.to, 2, gl.FLOAT, false);
        attrib(bufColor, loc.color, 4, gl.UNSIGNED_BYTE, true);
        attrib(bufSize, loc.size, 1, gl.FLOAT, false);
        gl.uniform2f(loc.res, v.w, v.h);
        gl.uniform2f(loc.off, v.x, v.y);
        gl.uniform1f(loc.t, state.t);
        gl.uniform1f(loc.dpr, dpr * (v.mark || 1));
        gl.drawArrays(gl.POINTS, 0, n);
        return;
      }
      if (!ctx) return;
      ctx.setTransform(...X.toView(v));
      ctx.clearRect(v.x, v.y, v.w, v.h);
      if (!n) return;
      if (n>=16384 && state.t===1 && clip && dpr*(v.mark || 1)<=3) {
        const steps=raster(ctx,state,colors,sizes);
        if (staged) return steps;
        X.tasks.finish(steps);
        return;
      }
      ctx.save();
      if (clip) { ctx.beginPath(); ctx.rect(clip.x, clip.y, clip.w, clip.h); ctx.clip(); }
      const t = state.t, f = state.from, to = state.to;
      let previous = -1, alpha = -1;
      for (let i = 0; i < n; i++) {
        const x = f[2 * i] + (to[2 * i] - f[2 * i]) * t, y = f[2 * i + 1] + (to[2 * i + 1] - f[2 * i + 1]) * t;
        const s=sizes[i], r=Math.abs(s)*(v.mark || 1)/2, k=4*i;
        if (!colors[k+3] || x+r<v.x || x-r>v.x+v.w || y+r<v.y || y-r>v.y+v.h) continue;
        if (alpha!==colors[k+3]) { alpha=colors[k+3]; ctx.globalAlpha=alpha/255; }
        const rgb=(colors[k]<<16) | (colors[k+1]<<8) | colors[k+2];
        if (rgb!==previous) {
          ctx.fillStyle=ctx.strokeStyle=`rgb(${colors[k]},${colors[k+1]},${colors[k+2]})`;
          previous=rgb;
        }
        ctx.beginPath();
        if (s < 0) {
          const d = r - 1.1*(v.mark || 1);
          ctx.moveTo(x, y - d); ctx.lineTo(x + d, y); ctx.lineTo(x, y + d); ctx.lineTo(x - d, y); ctx.closePath();
          ctx.lineWidth = 1.6*(v.mark || 1); ctx.lineJoin = 'round'; ctx.stroke();
        } else { ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill(); }
      }
      ctx.restore();
      ctx.globalAlpha = 1;
    }

    return {
      resize(w, h, view, redraw = true) {
        state.view = X.fitCanvas(canvas, w, h, view);
        if (redraw) draw();
      },
      // positions: Float32Array of x, y pairs; glide from the dots' current places when `glide` holds and the counts
      // match.
      set(positions, rgba, size, clip, glide, runs, staged=false) {
        cancelAnimationFrame(state.anim);
        const previous=state.n;
        state.n=positions.length/2;
        if (state.n && !gl && (!ctx || (!triedGPU && state.n>=4096))) initialize();
        let from = positions;
        if (glide && state.to && previous===state.n && (gl || state.n<4096)) {
          from = new Float32Array(positions.length);
          const t = state.t, f0 = state.from, t0 = state.to;
          for (let i = 0; i < from.length; i++) from[i] = f0[i] + (t0[i] - f0[i]) * t;
        }
        state.from = from; state.to = positions; state.clip = clip;
        state.runs=runs || [{start:0,end:state.n,left:-Infinity,right:Infinity,radius:0}];
        state.cache=null;
        colors = rgba; sizes = size;
        if (gl) {
          if (from!==positions) upload(bufFrom,from);
          upload(bufTo,positions); upload(bufColor,rgba); upload(bufSize,size);
        }
        if (from === positions) { state.t = 1; return draw(staged); }
        const start = performance.now(), D = 240;
        const step = (now) => {
          const k = Math.min(1, (now - start) / D);
          state.t = 1 - Math.pow(1 - k, 3);
          draw();
          if (k < 1) state.anim = requestAnimationFrame(step);
        };
        state.t = 0;
        draw();
        state.anim = requestAnimationFrame(step);
      },
      redraw: draw,
    };
  };
})();
