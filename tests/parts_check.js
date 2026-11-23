const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-8);let checks=0;const test=(name,f)=>{f();checks++;console.log('ok '+name);};
test('recursive dominant parts conserve the partition',()=>{
 const X={}; vm.runInNewContext(fs.readFileSync(`${__dirname}/../web/parts.js`,'utf8'),{window:{TX:X}});
 const parts=X.coarsenParts([[.01,.94,.04,.01,0]],[[1,2,3],[],[],[]],[0],4);
 assert.ok(parts.some(p=>p.node===1)); assert.ok(parts.some(p=>p.node===2));
 assert.deepEqual(Array.from(parts).flatMap(p=>Array.from(p.ks)).sort(),[0,1,2,3,4]);
 for(let n=2;n<100;n++){
  const children=Array.from({length:n},()=>[]);for(let k=1;k<n;k++)children[Math.floor((k-1)/2)].push(k);
  const mean=Array.from({length:3},(_,j)=>{const a=Array.from({length:n+1},(_,k)=>(k*17+j*11)%23);const sum=a.reduce((s,v)=>s+v,0);return a.map(v=>v/sum);});
  const out=X.coarsenParts(mean,children,[0],n);
  assert.deepEqual(Array.from(out).flatMap(p=>Array.from(p.ks)).sort((a,b)=>a-b),Array.from({length:n+1},(_,k)=>k));
 }
});
test('a child significant only in slow compilations gets its own band',()=>{
 const X={}; vm.runInNewContext(fs.readFileSync(`${__dirname}/../web/parts.js`,'utf8'),{window:{TX:X}});
 // This child is only 38% of its parent across the axis, but crosses 10% of compile time at the slow end.
 const mean=[[.05,.001,.949],[.06,.04,.9],[.06,.11,.83]], children=[[1],[]];
 const out=X.coarsenParts(mean,children,[0],2);
 assert.ok(out.some(p=>p.node===1),'sole significant child must survive without dominating its parent');
 assert.ok(out.some(p=>p.node===0&&p.kind==='own'));
 assert.deepEqual(Array.from(out).flatMap(p=>Array.from(p.ks)).sort(),[0,1,2]);
});
test('more space reveals siblings within their own branch',()=>{
 const X={};vm.runInNewContext(fs.readFileSync(`${__dirname}/../web/parts.js`,'utf8'),{window:{TX:X}});
 const row=[0,.25,.12,.11,.09,.43,0],children=[[1,2,3,4],[],[],[],[],[]];
 const bands=limit=>Array.from(X.coarsenParts([row],children,[0,5],6,limit)).filter(p=>!p.silent);
 const narrow=bands(3),local=narrow.find(p=>p.kind==='remainder');
 assert.equal(local.node,0);assert.deepEqual(Array.from(local.ks),[2,3,4]);
 assert.ok(narrow.some(p=>p.node===1));assert.ok(narrow.some(p=>p.node===5));
 const wide=bands(5);
 assert.ok(wide.every(p=>p.kind!=='remainder'));
 assert.deepEqual(wide.map(p=>p.node).sort(),[1,2,3,4,5]);
 for(const limit of [1,2,3,4,5,8]){
  const parts=Array.from(X.coarsenParts([row],children,[0,5],6,limit));
  assert.ok(parts.filter(p=>!p.silent).length<=limit);
  assert.deepEqual(parts.flatMap(p=>Array.from(p.ks)).sort(),row.map((_,i)=>i));
  near(parts.reduce((sum,p)=>sum+p.ks.reduce((n,k)=>n+row[k],0),0),1);
 }
});
test('sparse cubic sums equal separately interpolated paths',()=>{
 const X={};vm.runInNewContext(fs.readFileSync(`${__dirname}/../web/parts.js`,'utf8'),{window:{TX:X}});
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
  const grid=Array.from({length:100},(_,i)=>-1+(xs.at(-1)+2)*i/99),series=X.partSeries(xs,groups,grid,count);
  const columns=Array.from({length:count},(_,k)=>grid.map(x=>curve(xs,groups.map(g=>g.get(k)||0),x)));
  for(const ks of [[0],[1,2,5],Array.from({length:count},(_,k)=>k)]){
   const values=series.values(ks);
   grid.forEach((_,j)=>{const total=columns.reduce((s,c)=>s+c[j],0);near(values[j],total?ks.reduce((s,k)=>s+columns[k][j],0)/total:0);});
  }
 }
});
console.log(checks+' parts checks passed');
