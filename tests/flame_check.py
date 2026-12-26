#!/usr/bin/env python3
"""The full profile, callers and callees share selection, navigation and deep rows."""
import asyncio
import json
import random
import subprocess
import sys
import tempfile
from pathlib import Path
from playwright.async_api import async_playwright
from browser_check import ARGS, opened
from synth import Trace

ROOT=Path(__file__).resolve().parents[1]


def fixture(folder):
    file=folder/'spans.jsonl'
    with file.open('w') as out:
        for i in range(8):
            trace=Trace(random.Random(i),i)
            base=1_700_000_000_000_000_000+i*150_000_000
            def span(name,parent,start,end):
                return trace.span(name,parent,base+int(start*1_000_000),base+int(end*1_000_000))
            unit=span('Request','',0,100)
            for name,start,end in [('Left',0,40),('Right',40,100)]:
                parent=span(name,unit,start,end)
                shared=span('Shared',parent,start+5,end-5)
                span('Alpha',shared,start+6,start+16)
                deep=span('Beta',shared,start+18,end-6)
                if name=='Left':
                    for k in range(48):
                        # Odd units leave one microsecond of self time on Deep 46.
                        end=32.999 if k==47 and i%2 else 33
                        deep=span(f'Deep {k:02}',deep,19,end)
            for item in trace.spans: out.write(json.dumps(item)+'\n')
    subprocess.run([sys.executable,str(ROOT/'violinoscope.py'),str(file),'--unit','Request','-o',str(folder/'out')],check=True,capture_output=True)
    return (folder/'out/index.html').as_uri()


async def bar_point(page, name):
    return await page.evaluate('''name=>{
      const h=TX.flame.profileModel(),r=h.sync.rects.find(r=>r.node.name===name),[a,b]=TX.flame.heavyWindow(),
        box=document.querySelector('#flame').getBoundingClientRect();
      if(!r) throw Error(JSON.stringify({name,mode:TX.S.prof,focus:h.focus,side:TX.S.side,groups:TX.data.groups,inView:TX.allInView(),names:h.sync.rects.map(r=>r.node.name)}));
      return [box.left+16+((r.x0+r.x1)/2-a)/(b-a)*(box.width-36),box.top+TX.contentTop()+26+8+r.depth*15+7];
    }''',name)


async def check_colors(page):
    await page.evaluate("""()=>{TX.layout.fresh(); const [a,b]=TX.layout.add(['~pick:Left','~pick:Shared'],'Request');
      window.phaseColors=[a,b].map(id=>TX.T.cols[TX.data.columnIndex.get(id)]);
      TX.select(null);TX.go('timeline','chart');const t=TX.nav.model().start[0];TX.nav.set(t,t+100);}""")
    # Sample near the bottom of a bar, below its text. The chart keeps the recorded order.
    sample="""([mode,points,depth,anchor="Left"])=>{
      const c=document.querySelector('#flame-canvas'),ctx=c.getContext('2d'),
        sx=c.width/c.clientWidth,sy=c.height/c.clientHeight,top=TX.contentTop()+26;
      let y=top+6+15+12, x=f=>16+f*(c.clientWidth-36);
      if (mode==='profile') {
        const bar=TX.flame.profileModel().sync.rects.find(b=>b.node.name===anchor);
        y=top+8+(depth ?? bar.depth)*15+3;
        x=f=>16+(bar.x0+f*(bar.x1-bar.x0))*(c.clientWidth-36);
      }
      const color=f=>Array.from(ctx.getImageData(Math.floor(x(f)*sx),Math.floor(y*sy),1,1).data)
        .slice(0,3).map(v=>v.toString(16).padStart(2,'0')).join('');
      return points.map(f=>'#'+color(f));
    }"""
    async def after_paint():
        await page.evaluate('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))')
    await after_paint()
    async def choose(mode):
        await page.click('#timeline-order summary')
        await page.click(f'[data-slab-color={mode}]')
        await after_paint()

    a,b=await page.evaluate('window.phaseColors')
    colors=await page.evaluate(sample,['chart',[.02,.20,.38]])
    assert colors==[a,b,a],('chart',colors,[a,b,a])
    await choose('slab')
    assert await page.evaluate(sample,['chart',[.02,.20,.38]])==[a,a,a]
    await page.evaluate("TX.go('timeline','waterfall')")
    await after_paint()
    bar=page.locator('.tl-row[data-unit="0"][data-row="1"] .tl-bar')
    assert 'gradient' not in await bar.evaluate("el=>el.style.background")
    await choose('through')
    fill=await bar.evaluate("el=>el.style.background")
    assert 'linear-gradient' in fill and '12.5%' in fill and '87.5%' in fill,fill
    await page.evaluate("TX.go('profile','flame')")
    root,unowned=await page.evaluate("[TX.T.scheme==='dark' ? '#4a505a' : '#a9b0ba',TX.T.unowned]")
    for selected in [None,0]:
        await page.evaluate('(i)=>TX.select(i)',selected)
        await after_paint()
        for depth,points,color in [(0,[.1,.5,.9],root),(1,[.1,.5,.9],a),(2,[.1,.5],b)]:
            colors=await page.evaluate(sample,['profile',points,depth])
            assert colors==[color]*len(points),('merged',selected,depth,colors,color)
        mini=await page.evaluate("""()=>{
          const h=TX.flame.profileModel(),bar=h.sync.rects.find(b=>b.node.name==='Left');
          const c=document.createElement('canvas');
          c.width=400;c.height=(h.sync.maxDepth+1)*3+6;
          const ctx=c.getContext('2d');TX.flame.drawMini(ctx,c.width,c.height,TX.T);
          return [.1,.5,.9].map(f=>{
            const x=(bar.x0+f*(bar.x1-bar.x0))*c.width/h.extent;
            const rgb=ctx.getImageData(x,3+bar.depth*3,1,1).data.slice(0,3);
            return '#'+Array.from(rgb,v=>v.toString(16).padStart(2,'0')).join('');
          });
        }""")
        assert mini==[a]*3,('minimap',selected,mini,a)
        width,parts=await page.evaluate("""()=>{
          const h=TX.flame.profileModel(),bar=h.sync.rects.find(b=>b.node.name==='Left');
          const mix=bar.node.mix;
          return [bar.w,[...mix.values()].sort((a,b)=>a-b)];
        }""")
        units=8 if selected is None else 1
        assert width==40*units and parts==[10000*units,30000*units],(width,parts)
        await page.mouse.move(*(await bar_point(page,'Left')))
        tip=await page.locator('#tip').inner_text()
        assert tip.splitlines()[0]=='Left' and f'Shared · {30*units} ms' in tip,tip
    # The merged graph packs the 30 ms Shared child first and the 10 ms of Left self time last.
    for selected in [None,0]:
        await page.evaluate('(i)=>TX.select(i)',selected)
        await choose('through')
        for depth in [0,1]:
            assert await page.evaluate(sample,['profile',[.15,.62,.9],depth])==[b,b,a]
        miniature=await page.evaluate("""()=>{
          const h=TX.flame.profileModel(),bar=h.sync.rects.find(b=>b.node.name==='Left');
          const c=document.createElement('canvas');c.width=400;c.height=(h.sync.maxDepth+1)*3+6;
          const ctx=c.getContext('2d');TX.flame.drawMini(ctx,c.width,c.height,TX.T);
          return [0,1].map(depth=>[.15,.62,.9].map(f=>{
            const x=(bar.x0+f*(bar.x1-bar.x0))*c.width/h.extent;
            return '#'+[...ctx.getImageData(x,4+depth*3,1,1).data].slice(0,3).map(v=>v.toString(16).padStart(2,'0')).join('');
          }));
        }""")
        assert miniature==[[b,b,a],[b,b,a]],miniature
        await choose('slab')
    await page.evaluate("""()=>{TX.select(null);TX.layout.fresh();
      TX.layout.add(['~pick:Left','~pick:Alpha'],'Request');TX.spans.pick('Shared');TX.go('profile','callers');}""")
    await after_paint()
    for depth,color in [(0,root),(1,a),(2,unowned)]:
        colors=await page.evaluate(sample,['profile',[.1,.5,.9],depth])
        assert colors==[color]*3,('callers',depth,colors,color)
    wrapper,child=await page.evaluate("""()=>{TX.layout.fresh();
      const ids=TX.layout.add(['~pick:Deep 46','~pick:Deep 47'],'Request');
      TX.spans.pick('Deep 45');TX.go('profile','callees');
      return ids.map(id=>TX.T.cols[TX.data.columnIndex.get(id)]);
    }""")
    for selected in [0,1]:
        await page.evaluate('(i)=>TX.select(i)',selected)
        await after_paint()
        for anchor,color in [('Deep 46',wrapper),('Deep 47',child)]:
            colors=await page.evaluate(sample,['profile',[.1,.5,.9],None,anchor])
            assert colors==[color]*3,('callees',selected,anchor,colors,color)
        times=await page.evaluate("""()=>{
          const bar=TX.flame.profileModel().sync.rects.find(b=>b.node.name==='Deep 46');
          return [...bar.node.mix.values()].sort((a,b)=>a-b);
        }""")
        assert times==([14000] if selected==0 else [1,13999]),(selected,times)
    await page.evaluate("TX.spans.pick(null)")
    await page.evaluate('TX.select(null);TX.layout.fresh()')


async def check_zoom_detail(page):
    # Make the eight recorded units narrow enough to exercise both sides of the label threshold.
    await page.evaluate("""()=>{TX.spans.pick(null);TX.select(null);TX.go('timeline','chart');
      TX.layout.fresh();const ids=TX.layout.add(['~pick:Left','~pick:Shared'],'Request');
      window.sharedColor=TX.T.cols[TX.data.columnIndex.get(ids[1])];}""")
    for width in (21, 40):
        result=await page.evaluate("""async width=>{
          const el=document.querySelector('#flame'), c=document.querySelector('#flame-canvas');
          const frame=()=>new Promise(requestAnimationFrame), m=TX.nav.model(), unit=m.units[2];
          const duration=TX.data.units[unit].ms, start=m.start[unit], full=m.dMax-m.dMin;
          el.style.width=(36+Math.ceil(full*width/duration))+'px';TX.render();
          TX.nav.set(start,start+duration);await frame();await frame();
          TX.nav.set(m.dMin,m.dMax);await frame();
          const scale=(el.clientWidth-36)/full, x=f=>16+(start+f*duration-m.dMin)*scale;
          const y=TX.contentTop()+26+6+2*15+7, g=c.getContext('2d'), bounds=el.getBoundingClientRect();
          function sample() {
            const t=g.getTransform();
            return [.20,.40,.65].map(f=>[...g.getImageData(Math.floor(t.a*x(f)+t.e),Math.floor(t.d*y+t.f),1,1).data]);
          }
          const moving=sample();await new Promise(r=>setTimeout(r,140));
          const settled=sample();
          TX.spans.pick('Alpha');await frame();await frame();
          const dim=sample();TX.spans.pick(null);await frame();await frame();
          return {moving,settled,dim,hue:window.sharedColor,hit:[bounds.left+x(.2),bounds.top+y],gap:[bounds.left+x(.4),bounds.top+y]};
        }""",width)
        assert result['moving']==result['settled'],(width,result)
        left,gap,right=result['moving']
        assert left[3]==right[3]==255 and gap[3]==0,(width,result)
        assert bytes(left[:3]).hex()==result['hue'][1:]==bytes(right[:3]).hex(),(width,result)
        assert 70<=result['dim'][0][3]<=80 and result['dim'][1][3]==0,(width,result)
        await page.mouse.move(*result['hit'])
        assert 'Shared' in await page.locator('#tip').inner_text(),(width,result)
        await page.mouse.move(*result['gap'])
        assert not await page.locator('#tip').is_visible(),(width,result)
    await page.evaluate("document.querySelector('#flame').style.width='';TX.layout.fresh();TX.render()")


async def main():
    errors=[]
    with tempfile.TemporaryDirectory(prefix='violinoscope-flame-') as tmp:
        url=fixture(Path(tmp))
        async with async_playwright() as p:
            browser=await p.chromium.launch(args=ARGS)
            page=await opened(browser,url,errors)
            await page.evaluate(Path(__file__).with_name('flame_rows_browser.js').read_text())
            await page.emulate_media(color_scheme='dark')
            await check_colors(page)
            await check_zoom_detail(page)
            for mode in ['flame','callers','callees']:
                await page.evaluate("mode=>{TX.select(null);TX.spans.pick('Shared');TX.go('profile',mode);}",mode)
                await page.wait_for_timeout(150)
                assert await page.locator('#flame').is_visible()
                assert await page.locator('#overview').is_visible()
                assert await page.locator('#spans').is_hidden()
                assert await page.locator('#prof-modes [data-prof=callers]').inner_text()=='Callers'
                assert await page.locator('#prof-modes [data-prof=callees]').inner_text()=='Callees'
                anchor=await page.evaluate('TX.flame.profileModel().focus || null')
                original=await page.evaluate('TX.flame.heavyWindow()')
                if mode=='flame':
                    await page.emulate_media(reduced_motion='reduce')
                    assert await page.evaluate('()=>{TX.flame.setHeavyWindow(.25,.75,true);return TX.flame.heavyWindow()}')==[.25,.75]
                    await page.locator('#ov-fit').click()
                    assert await page.evaluate('TX.flame.heavyWindow()')==original
                    await page.keyboard.press('Escape')
                    assert await page.evaluate('TX.flame.heavyWindow()')==[.25,.75]
                    await page.keyboard.press('Escape')
                    assert await page.evaluate('TX.flame.heavyWindow()')==original
                    await page.emulate_media(reduced_motion='no-preference')
                target='Right' if mode in ('flame','callers') else 'Alpha'
                pt=await bar_point(page,target)
                # Single click selects without zooming or changing the focused root.
                await page.mouse.click(*pt);await page.wait_for_timeout(100)
                assert await page.evaluate('TX.S.name')==target
                await page.wait_for_function('expected=>TX.flame.heavyWindow().every((x,i)=>Math.abs(x-expected[i])<1e-9)',arg=original,timeout=5000)
                assert await page.evaluate('TX.flame.profileModel().focus || null')==anchor
                # Double-click zooms to the very same bar, in every profile mode.
                await page.mouse.dblclick(*pt);await page.wait_for_timeout(300)
                zoomed=await page.evaluate('TX.flame.heavyWindow()')
                assert zoomed[1]-zoomed[0]<original[1]-original[0],(mode,zoomed,original)
                await page.keyboard.press('Escape');await page.wait_for_timeout(300)
                await page.wait_for_function('expected=>TX.flame.heavyWindow().every((x,i)=>Math.abs(x-expected[i])<1e-9)',arg=original,timeout=5000)
                await page.keyboard.press('w');await page.wait_for_timeout(100)
                zoomed=await page.evaluate('TX.flame.heavyWindow()')
                assert zoomed[1]-zoomed[0]<original[1]-original[0]
                await page.keyboard.press('d');await page.wait_for_timeout(100)
                assert await page.evaluate('TX.flame.heavyWindow()[0]')>zoomed[0]
                await page.keyboard.press('f');await page.wait_for_timeout(300)
                await page.wait_for_function('expected=>TX.flame.heavyWindow().every((x,i)=>Math.abs(x-expected[i])<1e-9)',arg=original,timeout=5000)
                # The standard minimap chooses a window and double-click restores all.
                mini=await page.locator('#overview-canvas').bounding_box()
                x,y,w=mini['x'],mini['y']+20,mini['width']
                await page.mouse.move(x+w*.2,y);await page.mouse.down();await page.mouse.move(x+w*.6,y,steps=8);await page.mouse.up()
                cropped=await page.evaluate('TX.flame.heavyWindow()')
                assert abs(cropped[0]-.2)<.01 and abs(cropped[1]-.6)<.01,(mode,cropped)
                await page.mouse.dblclick(x+w*.4,y);await page.wait_for_timeout(300)
                await page.wait_for_function('expected=>TX.flame.heavyWindow().every((x,i)=>Math.abs(x-expected[i])<1e-9)',arg=original,timeout=5000)
                # Ctrl+wheel and pointer pan use exactly the same chart handlers.
                pt=await bar_point(page,target)
                await page.mouse.move(*pt);await page.keyboard.down('Control');await page.mouse.wheel(0,-100);await page.keyboard.up('Control');await page.wait_for_timeout(100)
                zoomed=await page.evaluate('TX.flame.heavyWindow()')
                assert zoomed[1]-zoomed[0]<original[1]-original[0]
                await page.mouse.down();await page.mouse.move(pt[0]+50,pt[1],steps=5);await page.mouse.up()
                assert await page.evaluate('TX.flame.heavyWindow()[0]')<zoomed[0]
                await page.keyboard.press('f');await page.wait_for_timeout(300)
                # A query selection filters all three graphs consistently.
                total=await page.evaluate('TX.flame.profileModel().total')
                await page.evaluate('TX.select(0)');await page.wait_for_timeout(100)
                assert abs(await page.evaluate('TX.flame.profileModel().total')-total/8)<1e-8
            # Deep rows remain accessible; the old renderer silently capped them.
            await page.evaluate("TX.select(null);TX.spans.pick('Shared');TX.go('profile','callees')")
            await page.wait_for_timeout(150)
            await page.mouse.move(400,400);await page.mouse.wheel(0,10000);await page.wait_for_timeout(100)
            shot=ROOT/'out-review/callees-deep.png';shot.parent.mkdir(parents=True,exist_ok=True)
            await page.screenshot(path=str(shot))
            # Scrolling clamps at the chart bottom: the last row sits 12 px above it.
            box=await page.locator('#flame').bounding_box()
            await page.mouse.move(box['x']+60,box['y']+box['height']-19)
            assert 'Deep 47' in await page.locator('#tip').inner_text()
            # The chronological chart must also expose deep stacks, including sampled profiles.
            await page.evaluate("TX.select(0);TX.go('timeline','chart')")
            await page.wait_for_timeout(300)
            await page.mouse.move(400,400);await page.mouse.wheel(0,10000);await page.wait_for_timeout(100)
            point=await page.evaluate('''()=>{
              const m=TX.nav.model(),[a,b]=TX.nav.win(),box=document.querySelector('#flame').getBoundingClientRect();
              return [box.left+16+(m.start[0]+25-a)/(b-a)*(box.width-36),box.top+box.height-19];
            }''')
            await page.mouse.move(*point)
            assert 'Deep 47' in await page.locator('#tip').inner_text()
            assert not errors,errors
            await browser.close()
    print('Shared flamegraph: three tabs, selection, zoom, pan, minimap, query filtering and deep rows passed')


if __name__=='__main__': asyncio.run(main())
