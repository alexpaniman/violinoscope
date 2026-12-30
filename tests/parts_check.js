const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-8);let checks=0;const test=(name,f)=>{f();checks++;console.log('ok '+name);};
const X={data:{units:[]},proj:()=>null};
for(const name of ['tasks','parts','range-layout','range-data'])
  vm.runInNewContext(fs.readFileSync(`${__dirname}/../web/${name}.js`,'utf8'),{window:{TX:X}});
const groupOf=map=>({n:1,keys:Uint32Array.from(map.keys()),sums:Float64Array.from(map.values())});
const seriesOf=(xs,groups,...rest)=>X.tasks.finish(X.partSeriesSteps(xs,groups.map(groupOf),...rest));
const packed=new WeakMap();
function partition(mean,children,tops,none,limit) {
 if(!packed.has(children)){
  const n=Math.max(children.length,none+1);
  const parent=new Int32Array(n).fill(-1),first=new Uint32Array(n),next=new Uint32Array(n);
  children.forEach((kids,k)=>kids.forEach((v,i)=>{
   parent[v]=k;
   if (i) next[kids[i-1]]=v; else first[k]=v;
  }));
  packed.set(children,{parent,first,next});
 }
 if (Array.isArray(mean) && !mean.score) {
  mean.score=ks=>{
   const series=mean.map(row=>ks.reduce((s,k)=>s+row[k],0));
   return Math.max(series.reduce((a,b)=>a+b,0)/Math.max(1,series.length),Math.max(0,...series)/2);
  };
 }
 return X.tasks.finish(X.partitionSteps(mean,packed.get(children),tops,none,limit));
}
test('duration and share labels distinguish recorded zero from a positive value',()=>{
  const window={};
  vm.runInNewContext(fs.readFileSync(`${__dirname}/../web/model.js`,'utf8'),{window});
  const {pctLabel,msLabel}=window.ExplorerModel;
  assert.deepEqual([0,1e-8,.01,.25,1,100].map(msLabel),['0','<.01','0.01','0.25','1.0','100']);
  assert.deepEqual([0,1e-8,.001,.1,1].map(pctLabel),['0','<0.1','0.1','10','100']);
});
test('strip occupancy matches a per-bin reference including subpixel edges and clipping',()=>{
  const BINS=23, window={ExplorerRender:{BINS}};
  vm.runInNewContext(fs.readFileSync(`${__dirname}/../web/model.js`,'utf8'),{window});
  const iv=[[0,1000],[-1,10.5,10.501,11,120,501,800,2300],[999.5,999.7],[],[0,101]],
    data={units:iv.map((_,i)=>({ms:i===4 ? 0 : 1})),meta:{units:200},measuredColumns:[{iv}]};
  const indices=iv.map((_,i)=>i), actual=X.tasks.finish(window.ExplorerModel.occupancySteps(data,0,indices));
  const expected=new Float64Array(BINS);
  for (const i of indices) {
    if (!data.units[i].ms) continue;
    for (let cell=0;cell<200;cell++) {
      const covered=iv[i].some((a,j)=>!(j%2) && a<(cell+1)*5 && iv[i][j+1]>cell*5);
      if (!covered) continue;
      for(let k=0;k<BINS;k++) expected[k]+=Math.max(0,Math.min(k+1,(cell+1)*BINS/200)-Math.max(k,cell*BINS/200));
    }
  }
  actual.forEach((value,k)=>near(value,expected[k]/iv.length));
});
test('recursive dominant parts conserve the partition',()=>{
 const parts=partition([[.01,.94,.04,.01,0]],[[1,2,3],[],[],[]],[0],4);
 assert.ok(parts.some(p=>p.node===1)); assert.ok(parts.some(p=>p.node===2));
 assert.deepEqual(Array.from(parts).flatMap(p=>Array.from(p.ks)).sort(),[0,1,2,3,4]);
 for(let n=2;n<100;n++){
  const children=Array.from({length:n},()=>[]);for(let k=1;k<n;k++)children[Math.floor((k-1)/2)].push(k);
  const mean=Array.from({length:3},(_,j)=>{const a=Array.from({length:n+1},(_,k)=>(k*17+j*11)%23);const sum=a.reduce((s,v)=>s+v,0);return a.map(v=>v/sum);});
  const out=partition(mean,children,[0],n);
  assert.deepEqual(Array.from(out).flatMap(p=>Array.from(p.ks)).sort((a,b)=>a-b),Array.from({length:n+1},(_,k)=>k));
 }
});
test('duration details cover each band once and reuse whole subtrees at different sizes',()=>{
 const children=[[1,2],[4,3],[],[],[5],[],[]], row=[.05,.05,.22,.21,.03,.44,0];
 const mean=seriesOf([0],[new Map(row.map((v,k)=>[k,v]))],[0],row.length);
 const tops=[0];
 const parts=limit=>Array.from(partition(mean,children,tops,6,limit)).filter(p=>!p.silent);
 const [whole]=parts(1);
 assert.deepEqual(Array.from(whole.details,k=>typeof k==='number' ? k : Array.from(k)),[0,[1,4,5,3],2]);
 const buffer=whole.ks.buffer;
 assert.ok(buffer);
 assert.equal(whole.details[1].buffer,buffer);
 for (const limit of [2,3,7,1,5]) for (const p of parts(limit)) {
  const ks=Array.from(p.details).flatMap(d=>typeof d==='number' ? [d] : Array.from(d));
  assert.deepEqual(ks.sort(),Array.from(p.ks).sort());
  near(p.details.reduce((s,d)=>s+mean.valueAt(d,0),0),mean.values(p.ks)[0]);
  for (const d of p.details) if (typeof d!=='number') assert.equal(d.buffer,buffer);
 }
});
test('a child significant only in slow compilations gets its own band',()=>{
 // This child is only 38% of its parent across the axis, but crosses 10% of compile time at the slow end.
 const mean=[[.05,.001,.949],[.06,.04,.9],[.06,.11,.83]], children=[[1],[]];
 const out=partition(mean,children,[0],2);
 assert.ok(out.some(p=>p.node===1),'sole significant child must survive without dominating its parent');
 assert.ok(out.some(p=>p.node===0&&p.kind==='own'));
 assert.deepEqual(Array.from(out).flatMap(p=>Array.from(p.ks)).sort(),[0,1,2]);
});
test('more space reveals siblings within their own branch',()=>{
 const row=[0,.25,.12,.11,.09,.43,0],children=[[1,2,3,4],[],[],[],[],[]];
 const bands=limit=>Array.from(partition([row],children,[0,5],6,limit)).filter(p=>!p.silent);
 const narrow=bands(3),local=narrow.find(p=>p.kind==='remainder');
 assert.equal(local.node,0);assert.deepEqual(Array.from(local.ks),[2,3,4]);
 assert.ok(narrow.some(p=>p.node===1));assert.ok(narrow.some(p=>p.node===5));
 const wide=bands(5);
 assert.ok(wide.every(p=>p.kind!=='remainder'));
 assert.deepEqual(wide.map(p=>p.node).sort(),[1,2,3,4,5]);
 for(const limit of [1,2,3,4,5,8]){
  const parts=Array.from(partition([row],children,[0,5],6,limit));
  assert.ok(parts.filter(p=>!p.silent).length<=limit);
  assert.deepEqual(parts.flatMap(p=>Array.from(p.ks)).sort(),row.map((_,i)=>i));
  near(parts.reduce((sum,p)=>sum+p.ks.reduce((n,k)=>n+row[k],0),0),1);
 }
});
test('sparse cubic sums equal separately interpolated paths',()=>{
 function curve(xs,ys,x){
  const n=xs.length;if(!n)return 0;if(x<=xs[0])return ys[0];if(x>=xs[n-1])return ys[n-1];
  const h=xs.slice(1).map((v,i)=>v-xs[i]),d=h.map((v,i)=>(ys[i+1]-ys[i])/v),m=Array(n).fill(0);
  m[0]=d[0];m[n-1]=d[n-2];
  for(let i=1;i<n-1;i++)if(d[i-1]*d[i]>0){const a=2*h[i]+h[i-1],b=h[i]+2*h[i-1];m[i]=(a+b)/(a/d[i-1]+b/d[i]);}
  let i=0;while(xs[i+1]<x)i++;const t=(x-xs[i])/h[i],t2=t*t,t3=t2*t;
  return (2*t3-3*t2+1)*ys[i]+(t3-2*t2+t)*h[i]*m[i]+(-2*t3+3*t2)*ys[i+1]+(t3-t2)*h[i]*m[i+1];
 }
 for(let n=1;n<20;n++){
  const xs=Array.from({length:n},(_,i)=>i*i+.3*i), count=25;
  const groups=xs.map((_,i)=>new Map(Array.from({length:count},(_,k)=>[k,(i*17+k*23)%7<3?0:((i+k)%13)/13]).filter(([,v])=>v)));
  const grid=Array.from({length:100},(_,i)=>-1+(xs.at(-1)+2)*i/99),series=seriesOf(xs,groups,grid,count);
  const columns=Array.from({length:count},(_,k)=>grid.map(x=>curve(xs,groups.map(g=>g.get(k)||0),x)));
  for(const ks of [[0],[1,2,5],Array.from({length:count},(_,k)=>k)]){
   const values=series.values(ks);
   grid.forEach((_,j)=>{
    const total=columns.reduce((s,c)=>s+c[j],0);
    near(values[j],total?ks.reduce((s,k)=>s+columns[k][j],0)/total:0);
    near(series.valueAt(ks,j),values[j]);
    if (ks.length===1) near(series.valueAt(ks[0],j),values[j]);
   });
   near(series.score(ks),Math.max(Math.max(...values)/2,values.reduce((sum,v)=>sum+v,0)/values.length));
  }
 }
});
test('recorded substeps inherit their owner color and stay adjacent on both plots',()=>{
 const labels=['Compile','Prepare','Optimize','Parse','Inline','Outside'];
 const branches={parent:[-1,0,0,1,2,-1],first:[1,3,4,0,0,0],next:[0,2,0,0,0,0]};
 X.layout={
  *breakdownSteps(){return {labels,ids:['all','pre','opt'],branches,tops:[0],none:5};},
  familyOf:id=>({pre:'gold',opt:'blue'})[id]
 };
 function plot(row){
  const mean=seriesOf([0],[new Map(row.map((v,k)=>[k,v]))],[0],labels.length);
  return {source:{mean,grid:[0]}};
 }
 const panels=[plot([0,.1,.2,.3,.4]),plot([0,.4,.3,0,.3])];
 X.tasks.finish(X.rangeData.breakdownSteps({panels,DOMH:160},8));
 for (const {dom} of panels) {
  assert.deepEqual(Array.from(dom.parts,p=>p.hue),['gold','gold','blue','blue']);
  assert.deepEqual(Array.from(dom.parts,p=>p.node),[1,3,2,4]);
  near(dom.cum[0].at(-1),1);
 }
 near(panels[1].dom.mean[0][1],0);
});
test('reordering crowded plots keeps the same shares without rereading paths',()=>{
 const labels=['Request','Read','Decode','Write','Encode','Save','Send','Outside'];
 const branches={parent:[-1,0,0,0,0,0,0,-1],first:[1,0,0,0,0,0,0,0],next:[0,2,3,4,5,6,0,0]};
 X.layout={
  *breakdownSteps(){return {labels,ids:labels.slice(0,7),branches,tops:[0],none:7};},
  familyOf:id=>labels.indexOf(id)<5?'teal':'gold'
 };
 const rows=[[0,.01,.01,.01,.01,.46,.50],[0,.01,.01,.01,.01,.50,.46]];
 const panels=rows.map(row=>{
  const mean=seriesOf([0],[new Map(row.map((v,k)=>[k,v]))],[0],labels.length);
  return {source:{mean,grid:[0]}};
 });
 const rc={panels,DOMH:134};
 X.tasks.finish(X.rangeData.breakdownSteps(rc,24));
 function check() {
  const order=Array.from(panels[0].dom.parts,p=>p.node);
  for (const [i,{dom}] of panels.entries()) {
   assert.deepEqual(Array.from(dom.parts,p=>p.node),order);
   order.forEach((k,j)=>{
    near(dom.mean[0][j],rows[i][k]);
    near(dom.cum[0][j+1]-dom.cum[0][j],rows[i][k]);
   });
   near(dom.cum[0].at(-1),1);
  }
  return order;
 }
 const relaxed=check();
 for (const panel of panels) panel.source.mean.values=()=>assert.fail('Recomputed an existing curve');
 X.rangeData.orderBands(rc,true);
 assert.notDeepEqual(check(),relaxed);
 X.rangeData.orderBands(rc,false);
 assert.deepEqual(check(),relaxed);
});
test('a folded band crossing colors retains each family and all tooltip contributions',()=>{
 const labels=['Task','Prepare','Work','Parse','Clean','Outside'];
 const branches={parent:[-1,0,0,1,1,-1],first:[1,3,0,0,0,0],next:[0,2,0,4,0,0]};
 X.layout={
  *breakdownSteps(){return {labels,ids:labels.slice(0,3),branches,tops:[0],none:5};},
  familyOf:id=>({Prepare:'rose',Work:'gold'})[id]
 };
 const panels=[[.1,.1,.15,.25,.35,.05],[0,.4,.6,0,0,0]].map(row=>({
  source:{grid:[0],mean:seriesOf([0],[new Map(row.map((v,k)=>[k,v]))],[0],labels.length)}
 }));
 const rc={panels,DOMH:120};
 for (const limit of [1,2,3,4,6]) {
  X.tasks.finish(X.rangeData.breakdownSteps(rc,limit));
  for (const {dom} of panels) {
   near(dom.cum[0].at(-1),1);
   const covered=new Set();
   for (const [k,p] of dom.parts.entries()) {
    near(dom.mean[0][k],p.details.reduce((s,item)=>s+dom.sourceMean.valueAt(item,0),0));
    for (const id of p.ks) {
     assert(!covered.has(id));covered.add(id);
     assert.equal(p.hue,id===2?'gold':[1,3,4].includes(id)?'rose':null);
    }
   }
   assert.deepEqual([...covered].sort(),[0,1,2,3,4,5]);
   assert(dom.callouts.every(({k})=>dom.parts[k].kind==='whole'));
  }
  const prep=d=>d.parts.find(p=>p.visible && p.family===1 && p.node===1);
  assert.equal(prep(panels[1].dom).label,'Prepare');
  if (limit===6) assert.equal(prep(panels[0].dom).label,'Rest of Prepare');
 }
});
test('labels stay inside the plot and relax grouping only to shorten crowded leaders',()=>{
 const {plan,callouts,GAP}=X.rangeLayout;
 for (const sizes of [[.25,.25,.25,.25],[.01,.01,.01,.01,.46,.5]]) {
  const byColor=sizes.map((v,i)=>({kind:'whole',hue:i<4?'gold':'rose'}));
  const bands={byColor,visible:new Set(byColor),curves:new Map(byColor.map((b,i)=>[b,[sizes[i]]]))};
  const {grouped,relaxed}=plan([{bands}],134);
  const a=callouts(grouped,bands,134), b=callouts(relaxed,bands,134);
  if (sizes.length===4) assert.equal(grouped,relaxed);
  else assert.ok(a.length<b.length);
  for (const rows of [a,b]) for (const [i,row] of rows.entries()) {
   assert.ok(row.ly>=GAP/2 && row.ly<=134-GAP/2 && Math.abs(row.ly-row.y)<=14);
   if (i) assert.ok(row.ly>=rows[i-1].ly+GAP-1e-8);
  }
 }
});
test('an isolated slow observation never inherits the fast population average',()=>{
 const labels=['Task','Prepare','Work','Outside'];
 const branches={parent:[-1,0,0,-1],first:[1,0,0,0],next:[0,2,0,0]};
 X.data.units=Array.from({length:7},(_,i)=>({ms:i===6?15:i===5?2:1}));
 X.layout={
  *breakdownSteps(){return {labels,ids:labels.slice(0,3),branches,tops:[0],none:3,
    reader:()=>function* (units,visit){for (const i of units) visit(i,i===6?2:1,1,1);}};},
  familyOf:()=>null
 };
 const panel={groups:[{units:[0,1,2,3,4,5,6]}]};
 X.tasks.finish(X.rangeData.breakdownSteps({panels:[panel],DOMH:160,lo:0,hi:16,NB:16,
   bin:l=>Math.min(15,Math.floor(l)),log:v=>v,value:v=>v},6));
 near(panel.source.mean.valueAt(2,239),1);
 assert.equal(panel.source.support.at(-1).n,1);
 assert.equal(panel.source.support[110],null);
});
test('switching sides regroups sparse bins and weights individual units without rescanning',()=>{
 const labels=['Compile','Prepare','Optimize','Outside'];
 const branches={parent:[-1,0,0,-1],first:[1,0,0,0],next:[0,2,0,0]};
 X.data.units=Array.from({length:12},(_,i)=>({ms:i<6?1:3}));
 const left={units:[0,1,2,3,4]},right={units:[5,6,7,8,9,10]};
 let visits=0;
 X.layout={
  *breakdownSteps(){
   return {labels,ids:labels.slice(0,3),branches,tops:[0],none:3,reader(){
     return function* read(indices,visit) {
       for(const i of indices){
         assert.ok(i<11,'Read a reference dataset');
         visits++;
         visit(i,i<5?1:2,i+1,i+1);
         yield;
       }
     };
   }};
  },
  familyOf:id=>id
 };
 function plot(...groups) {
  const panels=groups.map(sides=>({groups:sides}));
  const rc={panels,DOMH:160,lo:0,hi:4,NB:4,bin:v=>Math.min(3,Math.floor(v)),log:v=>v,value:v=>v};
  X.tasks.finish(X.rangeData.breakdownSteps(rc,8));
  return panels.map(p=>p.source);
 }
 const [a,b]=plot([left],[right]);
 near(a.mean.valueAt(1,0),1);near(b.mean.valueAt(2,0),1);
 assert.equal(b.support[0].n,6);
 const [both]=plot([left,right]);
 near(both.mean.valueAt(1,0),5/6);near(both.mean.valueAt(2,0),1/6);
 near(both.mean.valueAt(1,239),0);near(both.mean.valueAt(2,239),1);
 assert.equal(both.support[0].n,6);assert.equal(both.support[239].n,5);
 const [again]=plot([left],[right]);
 near(again.mean.valueAt(1,0),1);
 assert.equal(visits,11);
});
test('one dense bucket can yield before its sparse index is complete',()=>{
 const n=140000, group=new Map();
 for(let k=0;k<n;k++)group.set(k,1/n);
 const steps=X.partSeriesSteps([1],[groupOf(group)],[0,1,2],n);
 assert.equal(steps.next().done,false);
 const series=X.tasks.finish(steps);
 near(series.valueAt(n-1,2),1/n);
 const half=Uint32Array.from({length:n/2},(_,i)=>2*i);
 for(const value of series.values(half))near(value,.5);
});
test('a deep chain of wrappers is traversed without rescoring each subtree',()=>{
 const n=25000,children=Array.from({length:n+3},(_,k)=>k<n ? [k+1] : []);
 children[n-1].push(n+1);
 const mean=seriesOf([0],[new Map([[n,.6],[n+1,.4]])],[0],n+3);
 const {score}=mean;let visits=0;
 mean.score=ks=>{visits+=ks.length;return score(ks);};
 const parts=Array.from(partition(mean,children,[0],n+2,10));
 assert.ok(visits<4*n);
 assert.deepEqual(parts.filter(p=>!p.silent).map(p=>p.node),[n,n+1]);
 assert.equal(new Set(parts.flatMap(p=>Array.from(p.ks))).size,n+3);
});
test('very wide breakdowns score branches without materializing a curve per leaf',()=>{
 const n=145000, children=Array.from({length:n+2},()=>[]);
 for(let k=1;k<=n;k++)children[0].push(k);
 const mean=seriesOf([0,1],[new Map([[1,.6],[2,.4]]),new Map([[1,.3],[n,.7]])],[0,.5,1],n+2);
 mean.values=()=>assert.fail('Only displayed bands need full curves');
 const parts=partition(mean,children,[0],n+1,12);
 assert.equal(parts.reduce((sum,p)=>sum+p.ks.length,0),n+2);
 assert.deepEqual(Array.from(parts).filter(p=>!p.silent).map(p=>p.node).sort((a,b)=>a-b),[1,2,n]);
 const blank=seriesOf([],[],[1,2,3],n);
 near(blank.score([10]),0);
 near(blank.valueAt(10,1),0);
});
console.log(checks+' parts checks passed');
