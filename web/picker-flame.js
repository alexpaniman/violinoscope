// The picker and the merged profile use the same packed rectangles and ownership strip.
(function () {
  'use strict';
  const X=window.TX, {chartSteps,phaseStripSteps,visitStrip}=X.flameGeometry;
  const cache=new WeakMap();
  const tone=part=>part===0 ? '--picker-free' : part===1 ? '--picker-covered' :
    '--picker-'+window.ViolinTree.phaseHues[part-2];
  function paint(strip,x0,x1) {
    const stops=[];
    visitStrip(strip,x0,x1,(a,b,part)=>{
      const color='var('+tone(part)+')';
      stops.push({color,from:100*(a-x0)/(x1-x0),to:100*(b-x0)/(x1-x0)});
    });
    if (stops.length<2) return stops[0]?.color || 'var(--picker-free)';
    return 'linear-gradient(to right,'+stops.map(s=>s.color+' '+s.from+'% '+s.to+'%').join(',')+')';
  }
  // Keep the temporary palette and chart out of the cached plot. Only
  // callers with several colors need a map while composing the strip.
  function* geometry(forest,colors) {
    const empty=[], nodes=[{depth:-1,kids:empty}];
    class Frame {
      constructor(route,depth,weight) {
        this.route=route;this.depth=depth;this.weight=weight;
        this.kids=empty;this.part=0;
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
      get mix() {
        const values=new Map();
        for (const [part,times] of colors) if (times[this.route]) values.set(part,times[this.route]);
        return values;
      }
    }
    let total=0,visited=0;
    for (let k=0;k<nodes.length;k++) {
      if (!(++visited&8191)) yield;
      const parent=nodes[k];
      const children=yield* forest.childSteps(parent.route);
      for (const r of children) {
        if (!(++visited&8191)) yield;
        const weight=forest.weight(r);
        if (!weight) continue;
        if (!k) total+=weight;
        if (parent.kids===empty) parent.kids=[];
        parent.kids.push(nodes.length);
        nodes.push(new Frame(r,parent.depth+1,weight));
      }
    }
    const chart=yield* chartSteps(nodes,0,k=>nodes[k].weight,1/(total||1));
    return {rects:chart.rects,strip:yield* phaseStripSteps(chart,{nodes})};
  }
  X.pickerFlameSteps = function* (scope,side) {
    const forest=scope.forest(side);
    if (cache.has(forest)) return cache.get(forest);
    const {rects,strip}=yield* geometry(forest,yield* scope.coverageSteps(side));
    // Narrow bars affect ancestor colors but never need CSS or a tooltip
    // until zoom or a search gives them at least one visible pixel.
    class Slab {
      constructor({node,x0,x1,depth}) {
        this.route=node.route; this.share=node.share;
        this.x0=x0; this.x1=x1; this.depth=depth;
      }
      get label() {return forest.label(this.route);}
      get pick() {return forest.canPick(this.route);}
      get row() {return forest.row(this.route);}
      get paint() {return this.fill ||= paint(strip,this.x0,this.x1);}
      get detail() {return this.text ??= scope.detail(this.route,side);}
      bands(visit) {visitStrip(strip,this.x0,this.x1,(a,b,part)=>visit(a,b,tone(part)));}
    }
    const bars=[];
    for (const rect of rects) {
      if (bars.length && !(bars.length&16383)) yield;
      bars.push(new Slab(rect));
    }
    cache.set(forest,bars);
    return bars;
  };
})();
