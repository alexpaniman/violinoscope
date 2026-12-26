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
  const canvas=document.createElement('canvas'), ctx=canvas.getContext('2d',{willReadFrequently:true});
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
