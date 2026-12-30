// Compare the dense scanline with ordinary canvas bars at equal coordinates.
// The first chart level always uses the ordinary painter.
() => {
  const {rows}=TX.flamePaint, {frameAt}=TX.flameGeometry;
  const colors=['#2048a0','#ec5040','#6cc09c'];
  const color=n=>colors[n.k%3];
  const line=[];
  let x=0;
  for (let k=0;k<12000;k++) {
    if (k%149===0) x+=50;
    const x0=x;
    x+=k%619===12 ? 155 : k%9+1;
    line.push({x0,x1:x,node:{k,name:'f'+k}});
  }
  for (const {x0,x1,node} of line) {
    if (frameAt(line,x0)?.node!==node || frameAt(line,(x0+x1)/2)?.node!==node)
      throw Error('Wrong call selected on a dense level');
  }
  if (frameAt(line,line[148].x1+25)) throw Error('Gap selects a call');
  const canvas=document.createElement('canvas'), ctx=TX.chartContext(canvas);
  // The colored fill, selected frame and search outline all end at
  // the same visible edge, even when both ends are outside the window.
  canvas.width=240;canvas.height=44;
  const frame={x0:1,x1:9,depth:0,node:{name:'Visible frame',k:1}};
  const viewport={d0:3,d1:7,xL:16,xR:220,y0:5,top:0,bottom:40};
  const ink=ctx.strokeText;
  ctx.strokeText=()=>{throw Error('Flame labels should have no halo');};
  for (const strip of [null,[{end:3.75,part:0},{end:10,part:1}]]) {
    ctx.clearRect(0,0,240,44);
    rows(ctx,{levels:[[frame]]},viewport,{color,strip,selected:frame.node.name},{...TX.T,cols:colors});
    const alpha=x=>ctx.getImageData(x,5,1,1).data[3];
    if (alpha(15) || alpha(220) || !alpha(16) || !alpha(219)) throw Error('Selection outside the visible frame');
  }
  ctx.strokeText=ink;
  const bands=Array.from({length:3001},(_,i)=>({end:x*(i+1)/3001,part:i%3}));
  for (const strip of [null,bands]) for (const s of [1,1.5,2,3]) for (const crop of [0,.101,.26]) {
    canvas.width=320*s; canvas.height=20*s;
    function render(depth) {
      const levels=[];
      levels[depth]=line.map(r=>({...r,depth}));
      ctx.setTransform(s,0,0,s,-7,0);
      ctx.clearRect(-50,0,400,20);
      rows(ctx,{levels},{d0:x*crop,d1:x*(1-crop),xL:0,xR:340,y0:-20*depth,top:0,bottom:20},
        {color,strip,rowHeight:20},{...TX.T,cols:colors});
      return ctx.getImageData(0,0,canvas.width,18*s).data;
    }
    const plain=render(0), dense=render(1);
    const diff=plain.findIndex((v,i)=>v!==dense[i]);
    if (diff!==-1) throw Error('Dense frame mismatch at scale '+s+' crop '+crop+' bands '+!!strip+' byte '+diff);
  }
}
