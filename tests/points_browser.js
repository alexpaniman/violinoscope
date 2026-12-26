// Exercise the real shaders in headless Chromium. Normally the viewer
// intentionally chooses canvas over a software WebGL implementation.
async () => {
  const assert=(ok,message)=>{if (!ok) throw Error(message);};
  const id='test-dots';
  const canvas=document.createElement('canvas');
  canvas.id=id;
  document.body.appendChild(canvas);
  const points=TX.Points(canvas), clip={x:8,y:4,w:50,h:48};
  const context=HTMLCanvasElement.prototype.getContext;
  let gl;
  HTMLCanvasElement.prototype.getContext=function(mode,options) {
    if (this.id!==id || mode!=='webgl') return context.call(this,mode,options);
    gl=context.call(this,mode,{...options,failIfMajorPerformanceCaveat:false});
    // Hide the software renderer identifier for this one canvas.
    const extension=gl.getExtension.bind(gl);
    gl.getExtension=k=>k==='WEBGL_debug_renderer_info' ? null : extension(k);
    return gl;
  };
  function draw(n,glide=false) {
    const pos=new Float32Array(2*n), rgba=new Uint8Array(4*n), size=new Float32Array(n);
    pos.set([15,16,32,16,48,16,48,16,8,36]);
    rgba.set([240,0,0,255, 0,180,0,255, 255,0,0,128, 0,0,255,128, 0,0,240,255]);
    size.set([8,-12,8,8,10]);
    points.set(pos,rgba,size,clip,glide);
  }
  const active=()=>document.getElementById(id);
  function verify(pixel) {
    assert(pixel(15,16)[0]>225,'Missing red dot');
    assert(pixel(32,16)[3]===0 && pixel(36,16)[1]>120,'Expected hollow diamond');
    const [r,,b,a]=pixel(48,16);
    assert(b>r && r>42 && a>180 && a<205,'Incorrect transparency');
    assert(!pixel(6,36)[3] && pixel(9,36)[2]>225,'Incorrect clip');
  }
  try {
    points.resize(64,64,{x:0,y:0,w:64,h:64,s:1});
    draw(5);
    const sample=(x,y)=>active().getContext('2d').getImageData(x,y,1,1).data;
    verify(sample);
    draw(17000);
    assert(gl && gl.canvas===active(),'Large cloud did not switch to WebGL');
    const pixel=(x,y)=>{
      const data=new Uint8Array(4);
      gl.readPixels(x,63-y,1,1,gl.RGBA,gl.UNSIGNED_BYTE,data);
      return data;
    };
    verify(pixel);
    draw(17000,true);
    verify(pixel);
    assert(!gl.getError(),'WebGL draw failed');
    const lost=new Promise(resolve=>gl.canvas.addEventListener('webglcontextlost',resolve,{once:true}));
    gl.getExtension('WEBGL_lose_context').loseContext();
    await lost;
    assert(active()!==gl.canvas,'Lost WebGL context retained');
    verify(sample);
    points.resize(64,64,{x:0,y:0,w:64,h:64,s:2});
    verify((x,y)=>sample(2*x,2*y));
  } finally {
    HTMLCanvasElement.prototype.getContext=context;
    active().remove();
  }
}
