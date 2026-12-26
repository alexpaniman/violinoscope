// Fixed-height lists share a bounded native scroll rail. Row indices and
// row heights remain logical pixels even when the CSS height would overflow.
(function () {
  'use strict';
  const X=window.TX;
  const maxHeight=16000000;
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
  function ordered(items,compare) {
    if (items.length<=8192) return items.sort(compare);
    const root={}, maxDepth=2*Math.ceil(Math.log2(items.length));
    function prepare(node,lo,hi,from,to,depth) {
      if (node.done || from>=hi || to<=lo) return;
      if (!node.split) {
        if (hi-lo>1024 && depth<maxDepth) {
          const pivot=[items[lo],items[(lo+hi)>>>1],items[hi-1]].sort(compare)[1];
          let i=lo, j=hi-1;
          while (i<=j) {
            while (compare(items[i],pivot)<0) i++;
            while (compare(items[j],pivot)>0) j--;
            if (i<=j) {
              const tmp=items[i];items[i++]=items[j];items[j--]=tmp;
            }
          }
          if (i>lo && i<hi) {node.split=i;node.left={};node.right={};}
        }
        // Also bounds work on adversarially ordered inputs.
        if (!node.split) {
          const block=items.slice(lo,hi).sort(compare);
          for (let k=0;k<block.length;k++) items[lo+k]=block[k];
          node.done=true;
          return;
        }
      }
      prepare(node.left,lo,node.split,from,to,depth+1);
      prepare(node.right,node.split,hi,from,to,depth+1);
    }
    return {
      length:items.length,
      slice(from,to) {
        prepare(root,0,items.length,from,to,0);
        return items.slice(from,to);
      },
      at(i) {
        if (i<0) i+=items.length;
        if (i<0 || i>=items.length) return;
        prepare(root,0,items.length,i,i+1,0);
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
  X.rows={rail,ordered};
})();
