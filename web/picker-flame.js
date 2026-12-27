// The picker and the merged profile use the same packed rectangles and ownership strip.
(function () {
  'use strict';
  const X=window.TX, {chartSteps,phaseStripSteps}=X.flameGeometry;
  const cache=new WeakMap();
  // Keep the temporary palette and chart out of the cached plot. Only
  // callers with several colors need a map while composing the strip.
  function* geometry(forest,colors) {
    const empty=[], nodes=[{depth:-1,kids:empty}];
    class Frame {
      constructor(route,depth,weight) {
        this.route=route;this.depth=depth;this.weight=weight;
        this.kids=empty; this.part=0;
        for (const [part,times] of colors) {
          if (times[route]>(colors.get(this.part)?.[route] || 0)) this.part=part;
        }
        this.share=1-(colors.get(0)?.[route] || 0)/weight;
      }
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
    let total=0;
    yield* forest.timedSteps((k,r,weight)=>{
      const parent=nodes[k];
      if (!k) total+=weight;
      if (parent.kids===empty) parent.kids=[];
      parent.kids.push(nodes.length);
      nodes.push(new Frame(r,parent.depth+1,weight));
    });
    const tieBreak=(a,b)=>forest.byName(nodes[a].route,nodes[b].route);
    const chart=yield* chartSteps(nodes,0,k=>nodes[k].weight,1/(total||1),tieBreak);
    return {rects:chart.rects,strip:yield* phaseStripSteps(chart,{nodes})};
  }
  X.pickerFlameSteps = function* (scope,side) {
    const forest=scope.forest(side);
    if (cache.has(forest)) return cache.get(forest);
    const {rects,strip}=yield* geometry(forest,yield* scope.coverageSteps(side));
    // Drop the temporary weights and parent links before caching. The
    // renderer only needs a rectangle, name and dominant label color.
    class Slab {
      constructor({node,x0,x1,depth}) {
        this.route=node.route; this.share=node.share; this.part=node.part;
        this.x0=x0; this.x1=x1; this.depth=depth;
      }
      get node() {return this;}
      get name() {return forest.label(this.route);}
      get pick() {return forest.canPick(this.route);}
      get row() {return forest.row(this.route);}
      get detail() {return this.text ??= scope.detail(this.route,side);}
    }
    const bars=[];
    for (const rect of rects) {
      if (bars.length && !(bars.length&16383)) yield;
      bars.push(new Slab(rect));
    }
    const chart={bars,strip};
    cache.set(forest,chart);
    return chart;
  };
})();
