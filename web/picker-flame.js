// The picker and the merged profile use the same packed rectangles and ownership strip.
(function () {
  'use strict';
  const X=window.TX, {chartSteps,phaseStripSteps}=X.flameGeometry;
  const cache=new WeakMap();
  X.pickerFlameSteps = function* (scope,side) {
    const forest=scope.forest(side);
    if (cache.has(forest)) return cache.get(forest);
    let colors=yield* scope.coverageSteps(side);
    // A timed picker path occurs exactly once. Make the path its own bar
    // so the layout, ownership strip and canvas can share one object.
    class Frame {
      constructor(k,route,depth,w) {
        this.k=k;this.route=route;this.depth=depth;
        this.x0=NaN;this.x1=Infinity;
        this.part=0;
        const free=colors.get(0)?.[route] || 0;
        let best=free;
        for (const [part,times] of colors) {
          const value=times[route];
          if (value>best) {this.part=part;best=value;}
        }
        this.share=1-free/w;
      }
      get node() {return this;}
      get w() {return forest.weight(this.route);}
      get kids() {return children[this.k] || empty;}
      get async() {return forest.independent(this.route);}
      get name() {return forest.label(this.route);}
      get pick() {return forest.canPick(this.route);}
      get row() {return forest.row(this.route);}
      get detail() {return this.text ??= scope.detail(this.route,side);}
      get solidPart() {
        if (!this.share) return 0;
        let color;
        for (const [part,times] of colors) if (times[this.route]) {
          if (color!==undefined) return;
          color=part;
        }
        return color;
      }
      eachPart(visit) {
        for (const [part,times] of colors) if (times[this.route]) visit(times[this.route],part);
      }
    }
    const empty=[], root={depth:-1,kids:[]}, nodes=[root];
    const children=[root.kids];
    let total=0;
    yield* forest.timedSteps((k,r,weight)=>{
      const parent=nodes[k];
      if (!k) total+=weight;
      if (children[k]) children[k].push(nodes.length);
      else children[k]=[nodes.length];
      children.push(null);
      nodes.push(new Frame(nodes.length,r,parent.depth+1,weight));
    });
    const tieBreak=(a,b)=>forest.byName(nodes[a].route,nodes[b].route);
    const bar=k=>k ? nodes[k] : {node:root,x0:0,x1:Infinity,depth:-1,w:0};
    const chart=yield* chartSteps(nodes,0,k=>nodes[k].w,1/(total||1),tieBreak,bar);
    const strip=yield* phaseStripSteps(chart,{nodes}), bars=chart.rects;
    // The paint and interaction passes only use the packed order. Release
    // the per-phase totals and child arrays before caching the graph. Index
    // the maximum width in short runs for hit testing after a zoom.
    colors=null;
    children.length=nodes.length=0;
    const block=128, maxWidth=new Float64Array(Math.ceil(bars.length/block));
    for (let i=0;i<bars.length;i++) {
      if (i && !(i&16383)) yield;
      const {x0,x1}=bars[i], b=Math.floor(i/block);
      maxWidth[b]=Math.max(maxWidth[b],x1-x0);
    }
    const result={bars,levels:chart.levels,strip,block,maxWidth};
    cache.set(forest,result);
    return result;
  };
})();
