// Row ordering and virtualized access. The trace index needs the complete
// order, while a visible list only needs the rows around its viewport.
(function () {
  'use strict';
  const X=window.TX;
  const maxHeight=16000000;
  // Row heights remain logical pixels even when CSS height would overflow.
  function rail(count,height,viewport) {
    const total=count*height, size=Math.min(maxHeight,total);
    const view=Math.max(1,viewport);
    const scale=total===size ? 1 : (total-view)/Math.max(1,size-view);
    const logical=scroll=>Math.max(0,Math.min(total-view,scroll*scale));
    function frame(scroll,pad=5) {
      const y=logical(scroll);
      const first=Math.max(0,Math.floor(y/height)-pad);
      const end=Math.min(count,Math.ceil((y+view)/height)+pad);
      // The visible rows retain their native height. Compress just the
      // spacers, including when a scrollbar drag jumps straight to the end.
      const top=Math.max(0,Math.round(first*height-y+y/scale));
      return {first,end,top,bottom:Math.max(0,size-top-(end-first)*height)};
    }
    function reveal(index,scroll) {
      const end=index*height, start=end+height-view;
      return Math.max(0,Math.min(end,Math.max(start,logical(scroll))))/scale;
    }
    return {size,frame,reveal,offset:index=>index*height/scale};
  }

  // A virtual list normally only needs its first screen. Partition large
  // inputs by rank, then sort each requested block once. The caller owns
  // the array and provides a total order, including a unique tie breaker.
  // A new query can prepare its first visible ranks in batches. The
  // partially partitioned array stays private until that window is ready.
  function* orderedSteps(items,compare,first=0,end=0) {
    if (items.length<=8192) return items.sort(compare);
    const root={}, maxDepth=2*Math.ceil(Math.log2(items.length));
    let visited=0;
    function* prepare(node,lo,hi,from,to,depth) {
      if (node.done || from>=hi || to<=lo) return;
      if (!node.split) {
        if (hi-lo>1024 && depth<maxDepth) {
          const pivot=[items[lo],items[(lo+hi)>>>1],items[hi-1]].sort(compare)[1];
          let i=lo, j=hi-1;
          while (i<=j) {
            while (compare(items[i],pivot)<0) {i++;if (!(++visited&16383)) yield;}
            while (compare(items[j],pivot)>0) {j--;if (!(++visited&16383)) yield;}
            if (i<=j) {
              const tmp=items[i];items[i++]=items[j];items[j--]=tmp;
              if (!(++visited&16383)) yield;
            }
          }
          if (i>lo && i<hi) {node.split=i;node.left={};node.right={};}
        }
        // Also bounds work on adversarially ordered inputs.
        if (!node.split) {
          const block=yield* sortSteps(items.slice(lo,hi),compare);
          for (let k=0;k<block.length;k++) {
            items[lo+k]=block[k];
            if (!(++visited&16383)) yield;
          }
          node.done=true;
          return;
        }
      }
      yield* prepare(node.left,lo,node.split,from,to,depth+1);
      yield* prepare(node.right,node.split,hi,from,to,depth+1);
    }
    if (end>first) yield* prepare(root,0,items.length,first,end,0);
    return {
      length:items.length,
      slice(from,to) {
        X.tasks.finish(prepare(root,0,items.length,from,to,0));
        return items.slice(from,to);
      },
      at(i) {
        if (i<0) i+=items.length;
        if (i<0 || i>=items.length) return;
        X.tasks.finish(prepare(root,0,items.length,i,i+1,0));
        return items[i];
      },
      indexOf(value) {
        const i=items.indexOf(value);
        if (i<0) return -1;
        // Determine the rank inside its still-unsorted block.
        let lo=0, hi=items.length, node=root;
        while (node.split) {
          if (i<node.split) {hi=node.split;node=node.left;}
          else {lo=node.split;node=node.right;}
        }
        if (node.done) return i;
        let rank=lo;
        for (let j=lo;j<hi;j++) if (compare(items[j],value)<0) rank++;
        return rank;
      },
    };
  }
  const ordered=(items,compare)=>X.tasks.finish(orderedSteps(items,compare));
  // Takes ownership of span IDs or chart bars and returns the sorted array,
  // which can be different. Both native runs and the merging are stable.
  function* sortSteps(ids,compare) {
    const n=ids.length, size=8192;
    if (n<=size) return ids.sort(compare);
    const typed=ArrayBuffer.isView(ids);
    function copy(from,to,start,end,k) {
      if (typed) to.set(from.subarray(start,end),k);
      else for (let i=start;i<end;i++) to[k++]=from[i];
    }
    for (let i=0;i<n;i+=size) {
      if (typed) ids.subarray(i,i+size).sort(compare);
      else {
        const run=ids.slice(i,i+size).sort(compare);
        copy(run,ids,0,run.length,i);
      }
      yield;
    }
    let dest=new ids.constructor(n);
    for (let step=size;step<n;step*=2) {
      for (let start=0;start<n;start+=2*step) {
        const mid=Math.min(n,start+step), end=Math.min(n,mid+step);
        if (mid===end || compare(ids[mid-1],ids[mid])<=0) {
          copy(ids,dest,start,end,start);
        } else {
          let a=start,b=mid,k=start;
          while (a<mid && b<end) {
            dest[k++]=compare(ids[a],ids[b])<=0 ? ids[a++] : ids[b++];
            if (!(k&16383)) yield;
          }
          if (a<mid) copy(ids,dest,a,mid,k);
          if (b<end) copy(ids,dest,b,end,k);
        }
        yield;
      }
      const source=ids; ids=dest; dest=source;
    }
    return ids;
  }
  function* indexOrder(n,compare) {
    const ids=new Uint32Array(n);
    for (let i=0;i<n;i++) {
      if (i && !(i&65535)) yield;
      ids[i]=i;
    }
    return yield* sortSteps(ids,compare);
  }
  X.rows={rail,ordered,orderedSteps,sortSteps,indexOrder};
})();
