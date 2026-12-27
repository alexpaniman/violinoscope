'use strict';
// Exercise the dense software path without requiring an installed GPU.
const assert=require('node:assert/strict'), fs=require('node:fs'), vm=require('node:vm');
const X={chartContext:canvas=>canvas.getContext('2d'),
  fitCanvas:(canvas,w,h,v)=>v,toView:()=>[1,0,0,1,0,0]}, window={TX:X};
for (const name of ['tasks','rows','flows','render','gl','flame-geometry'])
  vm.runInNewContext(fs.readFileSync(`${__dirname}/../web/${name}.js`,'utf8'),{window,cancelAnimationFrame(){}});
const R=window.ExplorerRender;
const prepare=spec=>X.tasks.finish(R.distributionSteps(spec));
{
  // One high-fanout caller must yield before traversal reaches child 1.
  // Equal weights and equal tie breakers preserve recorded order across runs.
  const kids=Array.from({length:70001},(_,i)=>i+1), weight=i=>i*17%43;
  const nodes=[{kids,depth:-1},...kids.map(()=>({depth:0}))];
  const compare=(a,b)=>a%7-b%7;
  const expected=kids.filter(weight).sort((a,b)=>weight(b)-weight(a) || compare(a,b));
  let visits=0;
  const steps=X.flameGeometry.chartSteps(nodes,0,i=>{visits++;return weight(i);},1,compare);
  assert.equal(steps.next().done,false);
  assert.ok(visits>0 && visits<kids.length);
  const {rects,width}=X.tasks.finish(steps);
  assert.deepEqual(Array.from(rects,r=>r.k),expected);
  assert.equal(width,expected.reduce((sum,k)=>sum+weight(k),0));
  for (let j=1;j<rects.length;j++) assert.equal(rects[j-1].x1,rects[j].x0);
}
{
  // A mixed caller can have many single-color children. Subtract their
  // contributions in batches without expanding their compact storage.
  const n=20000, kids=Array.from({length:n},(_,i)=>i+2);
  let visits=0;
  const child={depth:1,solidPart:1,eachPart(visit){visits++;visit(1,1);},
    get mix(){throw Error('Expanded a single-color call');}};
  const nodes=[{kids:[1],depth:-1},{depth:0,kids,mix:new Map([[1,n+1],[2,2]])},...kids.map(()=>child)];
  const chart=X.flameGeometry.chartTree(nodes,0,i=>i===1 ? n+3 : 1,1);
  // The graph build owns the dense coordinate copy. The first draw can
  // sample the packed row without rereading even one frame's coordinates.
  const line=chart.levels[1], pixels=new Uint32Array(400);
  const first=line[0];
  line[0]=new Proxy(first,{get(){throw Error('Dense coordinates read during draw');}});
  assert.equal(X.flameGeometry.pixelRow(line,0,0,n,0,1/50,1,0,pixels).length,0);
  line[0]=first;
  for (let x=0;x<pixels.length;x++) assert.equal(pixels[x],x*50+26);
  const mini=(w,extent=n)=>X.flameGeometry.miniSteps(chart,extent,w,10);
  const work=mini(400);
  assert.equal(work.next().done,false);
  assert.equal(chart.overview,undefined,'An incomplete overview must not be visible');
  const overview=X.tasks.finish(work);
  assert.equal(X.tasks.finish(mini(400)),overview);
  assert.equal(overview.pixels[0],0);
  assert.equal(overview.pixels[2*400],1);
  assert.equal(overview.pixels[2*400+1],51);
  assert.equal(overview.pixels[3*400],-1);
  const resized=X.tasks.finish(mini(200));
  assert.notEqual(resized,overview);
  assert.equal(resized.pixels[2*200+1],101);
  const other=X.tasks.finish(mini(200,n*2));
  assert.notEqual(other,resized);
  assert.equal(other.pixels[2*200+100],-1);
  const steps=X.flameGeometry.phaseStripSteps(chart,{nodes});
  while (!visits) assert.equal(steps.next().done,false);
  assert.ok(visits<n);
  assert.equal(chart.strip,undefined);
  const strip=X.tasks.finish(steps);
  assert.equal(visits,n);
  assert.deepEqual(Array.from(strip,s=>[s.part,s.end]),[[1,n+1],[2,n+3]]);
  assert.equal(X.flameGeometry.phaseStrip(chart,{nodes}),strip);
  assert.equal(visits,n);
}
{
  const place=X.flameGeometry.laneAllocator(), ends=[];
  // Compare to first-fit in display order, including ties and zeroes.
  for (let i=0;i<20000;i++) {
    const start=Math.floor(i/8), end=start+(i*109)%83;
    const free=ends.findIndex(t=>t<=start);
    const lane=free<0 ? ends.length : free;
    assert.equal(place(start,end),lane);
    ends[lane]=end;
  }
  const simultaneous=X.flameGeometry.laneAllocator();
  for (let i=0;i<100000;i++) assert.equal(simultaneous(0,100000-i),i);
  for (let i=1;i<=100000;i++) assert.equal(simultaneous(i,100001),100000-i);
}
{
  const extreme=new Float64Array(2000000);
  extreme[123]=1;
  const density=R.kde(extreme);
  assert.ok(!density || density.dens.every(Number.isFinite));
}
{
  const left=Array.from({length:50000},(_,i)=>i*2);
  const right=[1,3,5], markers=[{units:[7,9],key:'mark'}];
  const values=new Map([[0,0],[4,2],[8,1],[99998,1.5],[1,3],[5,4],[9,0]]);
  const spec={columns:['root','sparse'],left,right,markers,value:i=>values.get(i)??NaN,scale:{fwd:x=>x,lo:0,hi:5}};
  const model=prepare(spec), h=model.cols[1].halves.left;
  assert.equal(h.count,4);
  assert.equal(h.median,1.25);
  assert.equal(h.u.length,4);
  assert.deepEqual([...h.samples],[0,4,8,99998]);
  assert.equal(h.v[0],0);
  assert.ok(Number.isNaN(h.v[1]));
  const options={half:20,dot:3,diamond:10,bare:c=>!c,xOf:c=>50+50*c,yOfU:u=>200-40*u,bottom:200,
    scale:spec.scale,rgb:{left:[10,20,30],right:[40,50,60],mark:[70,80,90]}};
  const {pos,rgba,size,pts}=X.tasks.finish(R.dotSteps(model,options));
  assert.equal(pos.length,2*2*7);
  assert.equal(size.at(-1),-10);
  assert.equal(pts[0].indexOf(0),-1);
  assert.equal(rgba[3],0);
  assert.equal(rgba[7*4+3],230,'opacity counts observations, including measured zeros');
  assert.equal(pts[1].indexOf(3),-1);
  const ids=[0,4,8,99998,1,5,9];
  assert.deepEqual([...pts[1].unit],ids);
  ids.forEach((id,i)=>assert.equal(pts[1].indexOf(id),i));
  assert.equal(pts[1].y.at(-1),200);
  assert.equal(R.sameSamples(model,prepare(spec)),true);
  const unchanged=prepare({...spec,measured:model}).cols[0];
  assert.equal(unchanged.halves.left,null);
  assert.equal(unchanged.halves.right,null);
  assert.equal(unchanged.series,undefined);
  values.delete(4); values.set(6,2);
  assert.equal(R.sameSamples(model,prepare(spec)),false);
  const simulated=prepare({...spec,measured:model}).cols[0].halves;
  assert.equal(simulated.left.median,h.median);
  assert.equal(simulated.left.v,undefined);
  assert.equal(simulated.right,null);
  const flat=prepare({...spec,left:[0,2,4,6],value:()=>1});
  const dots=X.tasks.finish(R.dotSteps(flat,options)).pts[1];
  assert.equal(new Set(dots.x).size,8);
  assert.ok(dots.y.every(y=>y===160));
  assert.ok(dots.x.slice(0,4).every(x=>x<100 && x>=84));
  assert.ok(dots.x.slice(4,7).every(x=>x>100 && x<=116));
  assert.deepEqual([...dots.x.slice(7)],[100,100]);
}
{
  // Compare median, identity and every horizontal rank to a stable full
  // numeric sort. Include ties, missing rows, fractions and a signed input.
  for (const n of [65,511,512,1025,55849]) for (const sign of [1,-1]) {
    const left=Array.from({length:n},(_,i)=>i);
    const values=left.map(i=>i%101===99 ? NaN : i%3===0 ? i%19 : sign*((i*23)%541)*1.5**(i%8-4));
    const model=prepare({columns:['A'],left,right:[],scale:{fwd:x=>x},value:i=>values[i]});
    const h=model.cols[0].halves.left;
    const samples=left.filter(i=>Number.isFinite(values[i]));
    const sorted=samples.map((_,i)=>i).sort((a,b)=>values[samples[a]]-values[samples[b]]);
    assert.deepEqual([...h.samples],samples);
    assert.equal(h.median,R.quantile(sorted.map(i=>values[samples[i]]),.5));
    for (let j=0;j<sorted.length;j++) {
      let expected=0, step=.5;
      for (let k=j+1;k;k>>>=1) {expected+=step*(k&1);step*=.5;}
      assert.equal(h.q[sorted[j]],expected);
    }
  }
}
for (const values of [
  [1,2,3,14,1000],
  Array.from({length:10000},(_,i)=>(i%234)*.0001+Math.sin(i%37)),
  Array.from({length:4000},(_,i)=>i<3990 ? 0 : i),
]) {
  const g=R.kde(values);
  for (const half of [10,23.8,100]) {
    const indices=R.outlineSamples(g.grid,[g.dens],half);
    assert.equal(indices[0],0);
    assert.equal(indices.at(-1),g.grid.length-1);
    for (let i=1;i<indices.length;i++) {
      const a=indices[i-1], b=indices[i];
      for (let j=a+1;j<b;j++) {
        const line=g.dens[a]+(g.dens[b]-g.dens[a])*(j-a)/(b-a);
        assert.ok(Math.abs(g.dens[j]-line)*half<=.060001);
      }
    }
  }
}

// The same indices have to keep two irregularly spaced boundaries in
// order. One curve has a narrow spike that the other does not share.
{
  const x=[0,.0001,.01,.5,.50001,.50002,.9,1];
  const a=[0,.1,.4,.4,1,.4,.3,0], b=[.4,.4,.5,.7,1,.7,.5,.3];
  const samples=R.outlineSamples(x,[a,b],20);
  assert.ok(samples.includes(4));
  for (let i=1;i<samples.length;i++) {
    const lo=samples[i-1],hi=samples[i];
    for (let j=lo+1;j<hi;j++) for (const y of [a,b]) {
      const line=y[lo]+(y[hi]-y[lo])*(x[j]-x[lo])/(x[hi]-x[lo]);
      assert.ok(Math.abs(y[j]-line)*20<=.060001);
    }
  }
}

const size=20, n=16384;
let result;
const ctx={
  setTransform(){}, clearRect(){},
  createImageData(w,h){return {width:w,height:h,data:new Uint8ClampedArray(4*w*h)};},
  putImageData(img,x,y){result={img,x,y};},
};
ctx.canvas={getContext:mode=>mode==='2d'?ctx:null,width:size,height:size};
const points=X.Points(ctx.canvas), pos=new Float32Array(2*n), rgba=new Uint8Array(4*n), diameters=new Float32Array(n);
pos.set([4.5,4.5,4.5,4.5, 6,4.5, 12.5,12.5, -100,6]);
rgba.set([255,0,0,128, 0,0,255,128, 0,255,0,255, 255,255,255,255, 0,255,0,255]);
diameters.set([2,2, 1, -8, 2]);
points.resize(size,size,{x:0,y:0,s:1,w:size,h:size},false);
points.set(pos,rgba,diameters,{x:2,y:3,w:17,h:15},false);
assert.deepEqual([result.x,result.y,result.img.width,result.img.height],[2,3,17,15]);
function pixel(x,y) {
  const {img}=result, k=4*((y-result.y)*img.width+(x-result.x));
  return [...img.data.subarray(k,k+4)];
}
assert.deepEqual(pixel(4,4),[85,0,170,192],'source-over mixing');
assert.equal(pixel(6,4)[3],128,'half-covered pixel');
assert.equal(pixel(12,12)[3],0,'hollow center of a diamond marker');
assert.equal(pixel(15,12)[3],255,'diamond edge');
assert.equal(pixel(2,6)[3],0,'offscreen points are clipped');
console.log('Outline accuracy, clipping, transparent dots and diamond markers passed');

// Two tile seams meet at this point. Compare every visible pixel against
// a fresh raster of just the window at a fractional device scale.
{
  const width=210, height=180, bytes=width*height*4, s=1.5;
  const rgba=new Uint8Array(4*n), positions=new Float32Array(2*n), diameters=new Float32Array(n);
  const runs=[];
  for (let k=0;k<8;k++) {
    const start=k*n/8, end=start+n/8, x=344+88*k;
    runs.push({start,end,left:x-15,right:x+15,radius:5});
    for (let i=start;i<end;i++) {
      positions[2*i]=x+14*Math.sin(i);
      positions[2*i+1]=344+110*Math.cos(i*37);
      rgba.set([i%255,122,246,52],4*i);
      diameters[i]=i%6 ? 2.8 : -8;
    }
  }
  let created=0;
  function surface() {
    const pixels=new Uint8ClampedArray(bytes);
    const context={
      canvas:{width,height,getContext:type=>type==='2d'?context:null},
      setTransform(){}, clearRect(){pixels.fill(0);},
      createImageData(w,h){created++;return ctx.createImageData(w,h);},
      putImageData(img,x,y) {
        const w=Math.min(img.width+x,width)-Math.max(x,0);
        for (let j=Math.max(0,y);j<Math.min(height,y+img.height);j++) {
          const a=((j-y)*img.width+Math.max(0,-x))*4;
          pixels.set(img.data.subarray(a,a+w*4),(j*width+Math.max(0,x))*4);
        }
      },
    };
    return {pixels,cloud:X.Points(context.canvas)};
  }
  const live=surface(), clip={x:2,y:2,w:1200,h:700};
  function check(x,y,mark,reset=false) {
    const view={x:x/s,y:y/s,w:width/s,h:height/s,s,mark};
    const ref=surface(), begin=created;
    live.cloud.resize(width,height,view,!reset);
    if (reset) live.cloud.set(positions,rgba,diameters,clip,false,runs);
    const added=created-begin;
    ref.cloud.resize(width,height,view,false);
    ref.cloud.set(positions,rgba,diameters,view,false);
    assert.ok(live.pixels.some(v=>v>0));
    assert.deepEqual(live.pixels,ref.pixels);
    return added;
  }
  assert.equal(check(414,420,1,true),4);
  assert.equal(check(498,486,1),0);
  assert.equal(check(930,450,1),2);
  assert.equal(check(414,420,1),0);
  assert.equal(check(414,420,.8),4);
  const stage=()=>live.cloud.set(positions,rgba,diameters,clip,false,runs,true);
  // Synchronous export drains the same pending work as the next frame.
  const full=live.pixels.slice(), pending=stage();
  assert.equal(pending.next().done,false);
  X.tasks.finish(pending);
  assert.deepEqual(live.pixels,full);
  // No tile may leak from a stale job after a pan or another edit.
  const panning=stage();
  assert.equal(panning.next().done,false);
  check(930,450,.8);
  const panned=live.pixels.slice();
  X.tasks.finish(panning);
  assert.deepEqual(live.pixels,panned);
  const undo=stage();
  assert.equal(undo.next().done,false);
  rgba.fill(128);
  assert.equal(check(414,420,.8,true),4);
  const changed=live.pixels.slice();
  X.tasks.finish(undo);
  assert.deepEqual(live.pixels,changed);
  console.log('Cached pans, tile boundaries, fractional scales and color changes agree with a full redraw');
}

// Keep hit targets as well as color samples identical to a full raster scan.
{
  const {sampleRows,timeIndex}=X.flameGeometry;
  const flat=[], flow={root:[],depth:[],mainDepth:6};
  let seed=757;
  const next=()=>seed=seed*16807%2147483647;
  for (let d=0;d<=flow.mainDepth;d++) {
    let start=0;
    for (let j=0;j<90;j++) {
      start+=next()%7;
      const duration=next()%11;
      flat.push(0,0,start,duration,0);
      flow.root.push(next()%9===0 ? 1 : 0);flow.depth.push(d);
      start+=duration;
    }
  }
  const index=timeIndex(flat,flow), all=Array.from(flow.root.keys()).filter(r=>!flow.root[r]);
  function pixels(rows,origin,scale,first,last,start,stop) {
    const result=new Array(7*stop);
    for (const r of rows) {
      const d=flow.depth[r];
      if (d<first || d>=last) continue;
      const a=origin+flat[r*5+2]*scale, w=flat[r*5+3]*scale;
      const x0=Math.max(start,Math.ceil(a-.5)), x1=Math.min(stop,Math.ceil(a+w-.5));
      for (let x=x0;x<x1;x++) result[d*stop+x]=r;
      if (x1<=x0) {
        const x=Math.floor(a+w/2);
        if (x>=start && x<stop) result[d*stop+x] ??= ~r;
      }
    }
    return result;
  }
  for (let i=0;i<1000;i++) {
    const args=[(next()%40-20)/4,[.001,.032,.125,.25,.5,1][next()%6],next()%4,4+next()%6,next()%4,5+next()%26];
    assert.deepEqual(pixels(sampleRows(index,flat,...args),...args),pixels(all,...args));
  }
  const overlap={root:[0,0],depth:[0,0],mainDepth:0};
  assert.equal(timeIndex([0,-1,0,9,0,0,0,2,2,0],overlap).disjoint,false);
}
console.log('Indexed timeline samples match 1000 full raster scans');

// The same time order used for self time supplies each Timeline level.
{
  const n=9000, flat=[0,-1,0,n+2,0];
  for (let i=0;i<n;i++) flat.push(0,0,n-i,2,0);
  const {rows,reach}=X.flameGeometry.timeIndex(flat,X.traceFlows({rows:flat}),true);
  for (let i=0;i<n;i++) {
    assert.equal(rows[i+1],n-i);
    assert.equal(reach[i+1],i+3);
  }
}
// Compare with an exhaustive chronological scan at each visible depth.
// Include unordered, overlapping, asynchronous and zero-duration calls.
// Only the first subpixel tick in a column survives. A wider frame starting
// in the same column must still be painted.
{
  const {visibleRows}=X.flameGeometry;
  let seed=3412;
  const next=()=>seed=seed*16807%2147483647;
  for (const ordered of [true,false]) {
    const flat=[], flow={root:[],depth:[],asyncRows:[],lo:new Float64Array(),mainDepth:5};
    let clock=-100;
    for (let r=0;r<3200;r++) {
      const other=next()%11===0;
      if (other) flow.asyncRows.push(r);
      flow.root.push(other?1:0);
      flow.depth.push(next()%6);
      clock+=next()%5;
      const start=ordered ? clock : (next()%6000)-40;
      flat.push(0,0,start,next()%51 ? next()%5 : next()%250,0);
    }
    if (!ordered) flow.timeOrder=X.tasks.finish(X.rows.indexOrder(flow.depth.length,(a,b)=>flat[5*a+2]-flat[5*b+2]));
    const sp={flat,flow};
    const lines=Array.from({length:6},(_,d)=>Array.from(flow.depth.keys())
      .filter(r=>!flow.root[r] && flow.depth[r]===d).sort((a,b)=>flat[5*a+2]-flat[5*b+2] || a-b));
    for (let i=0;i<500;i++) {
      const scale=[.25,1,2.5,10,40,120,250,1e3][next()%8], density=[1,1.25,1.5,2][next()%4];
      const first=next()%4,last=3+next()%6,a=(next()%200-100)/4,offset=(next()%5)/4;
      const left=10,right=150, lo=(left-a)*1000/scale, hi=(right-a)*1000/scale;
      const expected=[];
      for (const rows of lines.slice(first,last)) {
        let pixel;
        for (const r of rows) {
          const start=flat[r*5+2], width=flat[r*5+3];
          if (start>hi || start+width<lo) continue;
          if (width*scale*density<1000) {
            const x=Math.floor((a+start*scale/1000)*density+offset);
            if (pixel===x) continue;
            pixel=x;
          }
          expected.push(r);
        }
      }
      assert.deepEqual([...visibleRows(sp,a,scale,first,last,left,right,density,offset)],
        expected.concat(flow.asyncRows),JSON.stringify({ordered,scale,a,density,first,last,offset}));
    }
  }
  console.log('Indexed timeline ticks and overlapping frames match 1000 exhaustive scans');
}
