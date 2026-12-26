#!/usr/bin/env python3
"""Wheel distance, fold anchoring and zoom targets across concurrent compilations."""
import asyncio
import json
import subprocess
import sys
import tempfile
from pathlib import Path
from playwright.async_api import async_playwright
from browser_check import ARGS, opened

ROOT = Path(__file__).resolve().parents[1]


def fixture(folder):
    for unit in range(12):
        events = [{'ph':'X','name':'Compile','ts':0,'dur':100000,'pid':unit,'tid':0}]
        for branch in range(30):
            a = branch * 3000
            events.append({'ph':'X','name':f'Branch {branch}','ts':a,'dur':2800,'pid':unit,'tid':0})
            for depth in range(10):
                events.append({'ph':'X','name':f'Depth {depth}','ts':a+depth+1,'dur':2700-depth*2,'pid':unit,'tid':0})
        (folder/f'unit-{unit:02}.json').write_text(json.dumps({'beginningOfTime':1700000000000000,'traceEvents':events}))
    (folder/'long.json').write_text(json.dumps({'beginningOfTime':1700000000200000,'traceEvents':[
        {'ph':'X','name':'Compile','ts':0,'dur':1000000000,'pid':99,'tid':0}]}))
    out = folder/'out'
    subprocess.run([sys.executable,str(ROOT/'violinoscope.py'),f'Build={folder}/*.json','--unit','Compile','-o',str(out)],check=True,capture_output=True)
    # Exercise the browser scroll-height ceiling without millions of fixture rows.
    page = out/'index.html'
    text = page.read_text()
    assert 'MAXH = 8e6' in text
    page.write_text(text.replace('MAXH = 8e6','MAXH = 4096'))
    return page.as_uri()


async def pending_profile(browser,url,errors):
    """Force one yield before publishing. Another view or selection owns the next frame."""
    page=await opened(browser,url,errors)
    await page.evaluate("""()=>{
      window.completions=0;
      window.hold=(view,action,method='profileSteps')=>{
        const {batch}=TX.tasks, before=view[method], schedule=TX.yieldTask;
        // The small fixture would finish in one batch on most machines.
        TX.tasks.batch=steps=>steps.next();
        TX.yieldTask=()=>new Promise(resolve=>window.release=resolve);
        view[method]=function*(...args){
          yield;
          const result=yield* before(...args);
          completions++;
          return result;
        };
        try {action();}
        finally {
          TX.tasks.batch=batch;
          TX.yieldTask=schedule;
          view[method]=before;
        }
      };
      hold(TX.flame,()=>TX.go('profile','flame'));
    }""")
    assert await page.is_visible('#view-loading')
    assert await page.is_hidden('#overview')
    await page.click('[data-tab=spans]')
    await page.evaluate('release()')
    await page.wait_for_selector('#spans tr[data-name]')
    assert await page.evaluate("completions===0 && TX.S.view==='spans' && !TX.viewLoader.busy")
    await page.evaluate("hold(TX.flame,()=>TX.go('profile','flame'))")
    await page.evaluate('TX.select(2)')
    await page.evaluate('release()')
    await page.wait_for_function('!TX.viewLoader.busy')
    assert await page.evaluate("completions===0 && TX.flame.profileModel().unit===2")
    assert await page.is_visible('#overview')
    await page.evaluate("""()=>{
      const {profileSteps}=TX.spans;
      TX.spans.profileSteps=function*(){throw Error('test interruption');};
      TX.go('spans');
      TX.spans.profileSteps=profileSteps;
    }""")
    assert 'test interruption' in await page.inner_text('#view-loading')
    await page.click('#view-loading button')
    await page.wait_for_selector('#spans tr[data-name]')
    assert await page.is_hidden('#view-loading')
    assert await page.evaluate("!document.querySelector('#spans').inert")
    await page.evaluate("hold(TX.flame,()=>TX.go('timeline','chart'),'timelineSteps')")
    assert await page.is_visible('#view-loading')
    await page.click('[data-tl=waterfall]')
    await page.evaluate('release()')
    await page.wait_for_selector('.tl-row')
    assert await page.evaluate("completions===0 && TX.S.view==='timeline' && !TX.viewLoader.busy")
    await page.click('[data-tl=chart]')
    await page.wait_for_function("!TX.viewLoader.busy && !document.querySelector('#flame').inert")
    await page.close()


async def main():
    errors = []
    with tempfile.TemporaryDirectory(prefix='violinoscope-navigation-') as tmp:
        url = fixture(Path(tmp))
        async with async_playwright() as p:
            browser = await p.chromium.launch(args=ARGS)
            await pending_profile(browser,url,errors)
            page = await opened(browser,url,errors,init='''
              window.chartText=[];window.overviewPaints=0;
              const fill=CanvasRenderingContext2D.prototype.fillText,clear=CanvasRenderingContext2D.prototype.clearRect;
              CanvasRenderingContext2D.prototype.clearRect=function(...args){if(this.canvas.id==='flame-canvas')chartText=[];if(this.canvas.id==='overview-canvas')overviewPaints++;return clear.apply(this,args);};
              CanvasRenderingContext2D.prototype.fillText=function(text,x,y,...args){if(this.canvas.id==='flame-canvas')chartText.push({text,x,y});return fill.call(this,text,x,y,...args);};
            ''')
            assert await page.evaluate('TX.S.timeline')=='unit'
            await page.evaluate("TX.go('timeline','waterfall')")
            await page.click('#timeline-order summary')
            await page.click('[data-timeline=wall]')
            await page.wait_for_timeout(100)
            initial = await page.evaluate("""()=>{
              const choice=(units,timeline='auto')=>TX.M.initialTimeline({timeline},units);
              const root=(at,ds='A')=>({at,ds,ms:10});
              return [choice([root(0),root(10)]),choice([root(0),root(0,'B')]),
                choice([root(0),root(10010)]),choice([root(10011),root(0)]),choice([root(9),root(0)]),
                choice([root(0),root(9)],'wall'),choice([root(0)],'unit'),
                choice([root(0),root(9.998)]),choice([{at:0,ms:60000,ds:'A'},root(72000)])];
            }""")
            assert initial == ['wall','wall','wall','unit','unit','wall','unit','wall','wall'],initial
            # Adding the wall-clock epoch used to round the first tick back
            # into a folded gap forever. A view wholly inside a gap is empty.
            clock=await page.evaluate("""()=>{
              const ids=TX.data.units.map((u,i)=>i).filter(i=>TX.data.units[i].ms===100).slice(0,3);
              const units=ids.map(i=>TX.data.units[i]), times=units.map(u=>u.at);
              try {
                units.forEach((u,i)=>u.at=[0,20000.000099,22000][i]);
                const fold=TX.timeFold(ids), run=fold.runs[0];
                const near=TX.clockTicks(fold,1549.99,1600.01,1000);
                const after=TX.clockTicks(fold,1570,1630,1000);
                const large=[...TX.gridTicks(1e17,1e17+32,1)];
                return [fold.gaps.length,near.length,after.map(t=>t.d),large.length,run.toR(run.toD(units[1].at))];
              } finally {units.forEach((u,i)=>u.at=times[i]);}
            }""")
            assert clock[0:2]==[1,0] and clock[2] and all(d>=1600 for d in clock[2]),clock
            assert clock[3]==1 and abs(clock[4]-20000.000099)<1e-8,clock
            # Ten-nanosecond steps remain distinct across an absolute second
            # boundary, and a later unit can cover a seemingly idle gap.
            precision=await page.evaluate("""()=>{
              const identity={d0:0,d1:2000,toD:t=>t,toR:t=>t,gaps:[]};
              const ticks=TX.clockTicks({runs:[identity]},999.99995,1000.00005,1500);
              const ids=[0,1,2], times=ids.map(i=>TX.data.units[i].at), extent=TX.spanExtent;
              try {
                ids.forEach(i=>TX.data.units[i].at=i*30000);
                TX.spanExtent=i=>[i===2 ? -60000 : 0,100];
                const fold=TX.timeFold(ids);
                return [ticks.map(t=>t.label),fold.gaps.length,fold.runs[0].toD(60000),
                        TX.fmtSpan(61234.00012,.00001),TX.fmtSpan(-60010,10)];
              } finally {
                TX.spanExtent=extent;ids.forEach(i=>TX.data.units[i].at=times[i]);
              }
            }""")
            ticks=precision[0]
            assert len(ticks)>5 and len(set(ticks))==len(ticks),ticks
            assert any(t.endswith('.99999999') for t in ticks) and any(t.endswith('.00000000') for t in ticks),ticks
            assert precision[1:]==[0,60000,'1:01.23400012','−1:00.01'],precision
            # A zoom moves the minimap window over the same drawing. A resize repaints its base.
            await page.evaluate("TX.go('timeline','chart')")
            mini=await page.evaluate("""async()=>{
              const el=document.querySelector('#overview'), canvas=document.querySelector('#overview-canvas');
              const frame=document.querySelector('#ov-window'), after=()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
              await after();const [a,b]=TX.nav.win(),n=overviewPaints;
              TX.nav.set(a+.25*(b-a),a+.75*(b-a));await after();
              TX.render();
              const w=canvas.clientWidth, result=[overviewPaints-n,Number(frame.getAttribute('x')),
                Number(frame.getAttribute('width')),w];
              const prev=el.style.right;el.style.right='90px';TX.nav.draw();
              result.push(overviewPaints-n);el.style.right=prev;TX.nav.draw();
              const style=document.documentElement.style, line=style.getPropertyValue('--line');
              style.setProperty('--line','#abcdef');TX.render();
              result.push(overviewPaints-n);style.setProperty('--line',line);TX.render();
              TX.nav.set(a,b);await after();return result;
            }""")
            paints,x,width,full,repaint,theme=mini
            assert (paints,repaint,theme)==(0,1,3) and abs(x-(full*.25+.75))<1e-5 and abs(width-(full*.5-1.5))<1e-5,mini
            # A jump to the current bounds still reveals the requested unit.
            # Neither it nor a reduced-motion jump schedules intermediate frames.
            assert await page.evaluate("""()=>{
              const events=[], w=TX.nav.win().slice(), focus={unit:TX.nav.model().units[0],row:0};
              TX.on('window',e=>events.push(e));
              TX.nav.set(...w,{animate:true,push:true,focus});
              return events.length===1 && events[0].focus===focus && TX.nav.win().every((x,k)=>x===w[k]);
            }""")
            await page.emulate_media(reduced_motion='reduce')
            full=await page.evaluate('TX.nav.win().slice()')
            assert await page.evaluate('()=>{TX.nav.set(100,200,{animate:true});return TX.nav.win()}')==[100,200]
            await page.locator('#ov-fit').click()
            assert await page.evaluate('TX.nav.win()')==full
            await page.wait_for_function("document.querySelector('#ov-fit').disabled")
            await page.emulate_media(reduced_motion='no-preference')
            for mode, selector in [('chart','#flame-canvas'),('waterfall','#timeline')]:
                await page.evaluate('m=>TX.go("timeline",m)', mode)
                full = await page.evaluate('TX.nav.win().slice()')
                await page.evaluate('TX.nav.set(100,200)')
                for wheel in [{'deltaX':30},{'deltaY':30}]:
                    old = await page.evaluate('TX.nav.win()[0]')
                    await page.locator(selector).dispatch_event('wheel',{**wheel,'shiftKey':True,'bubbles':True,'cancelable':True})
                    window = await page.evaluate('TX.nav.win()')
                    assert window[0]>old and abs(window[1]-window[0]-100)<1e-5,(mode,wheel,window)
                await page.evaluate('w=>TX.nav.set(...w)',full)
            top = "document.querySelector('#timeline .tl-head').getBoundingClientRect().bottom"
            anchor = await page.evaluate(f'''()=>{{const y={top};const r=[...document.querySelectorAll('.tl-row')].find(r=>r.getBoundingClientRect().top>=y+150);return {{unit:r.dataset.unit,row:r.dataset.row,y:r.getBoundingClientRect().top}};}}''')
            selector = f'.tl-row[data-unit="{anchor["unit"]}"][data-row="{anchor["row"]}"]'
            await page.evaluate('document.querySelector("#timeline").addEventListener("wheel", e=>window.lastWheel={y:e.deltaY,mode:e.deltaMode})')
            await page.mouse.move(600,500)
            await page.mouse.wheel(0,100)
            await page.wait_for_timeout(100)
            delta = await page.evaluate('lastWheel.y')
            assert abs((await page.locator(selector).bounding_box())['y']-anchor['y']+delta)<1
            await page.locator('#timeline').dispatch_event('wheel',{'deltaY':2,'deltaMode':1,'bubbles':True,'cancelable':True})
            await page.wait_for_timeout(50)
            assert abs((await page.locator(selector).bounding_box())['y']-anchor['y']+delta+52)<1
            # A native scrollbar jump still covers the whole recording.
            await page.locator('#timeline').evaluate('e=>e.scrollTop=700')
            await page.wait_for_timeout(100)
            target = await page.evaluate(f'''()=>{{const y={top};const b=[...document.querySelectorAll('.tl-row button[data-fold]')].find(b=>{{const r=b.getBoundingClientRect();return r.top>y+50&&r.bottom<y+300;}});const r=b.closest('.tl-row');return {{unit:r.dataset.unit,row:r.dataset.row,y:r.getBoundingClientRect().top}};}}''')
            selector = f'.tl-row[data-unit="{target["unit"]}"][data-row="{target["row"]}"]'
            for _ in range(2):
                await page.locator(selector+' .tl-track').hover()
                assert await page.is_visible('#tip')
                await page.locator(selector+' button[data-fold]').click()
                await page.wait_for_timeout(100)
                assert await page.is_hidden('#tip')
                assert abs((await page.locator(selector).bounding_box())['y']-target['y'])<1
            await page.evaluate("TX.go('timeline','chart')")
            await page.wait_for_timeout(100)
            labels = await page.evaluate("chartText.filter(r=>r.text.startsWith('Concurrent lane'))")
            assert len(labels)>=3
            label = labels[2]
            target = await page.evaluate("TX.data.units.findIndex(u=>u.l==='unit-02')")
            await page.evaluate('(i)=>TX.select(i,{keepWindow:true})',target)
            await page.wait_for_timeout(100)
            assert labels==await page.evaluate("chartText.filter(r=>r.text.startsWith('Concurrent lane'))")
            await page.evaluate('TX.select(null,{keepWindow:true})')
            # Two real clicks must zoom to the original tiny bar, without expanding it between clicks.
            point = await page.evaluate('''({i,y})=>{const m=TX.nav.model(),[a,b]=TX.nav.win(),box=document.querySelector('#flame').getBoundingClientRect();return [box.left+Math.floor(16+(m.start[i]-a)/(b-a)*(box.width-36))+.5,box.top+y+11];}''',{'i':target,'y':label['y']})
            await page.mouse.click(*point)
            # A control reflow between native clicks must not change the zoom target.
            await page.evaluate("document.querySelector('#controls').style.paddingBottom='20px';TX.render()")
            await page.wait_for_function("y=>chartText.find(r=>r.text==='Concurrent lane 3')?.y>=y+20",
                                         arg=label['y'])
            expected_y = await page.evaluate("chartText.find(r=>r.text==='Concurrent lane 3').y+11")
            await page.mouse.down(click_count=2)
            await page.mouse.up(click_count=2)
            await page.wait_for_timeout(350)
            assert await page.evaluate('TX.S.sel')==target
            measured = await page.evaluate('''i=>{const [a,b]=TX.nav.win();return {width:b-a,center:(a+b)/2-TX.nav.model().start[i],labels:chartText.filter(r=>r.text.includes(TX.data.units[i].l))};}''',target)
            assert abs(measured['width']-110)<.001 and abs(measured['center']-50)<.001,measured
            assert measured['labels'] and abs(measured['labels'][0]['y']-expected_y)<1,(measured,expected_y)
            # Line-mode wheel events move vertically; they never zoom implicitly.
            before = await page.evaluate("({window:TX.nav.win().slice(),label:chartText.find(r=>r.text==='Concurrent lane 3')})")
            await page.locator('#flame-canvas').dispatch_event('wheel',{'deltaY':3,'deltaMode':1,'bubbles':True,'cancelable':True})
            await page.wait_for_timeout(100)
            assert before['window']==await page.evaluate('TX.nav.win()')
            after = await page.evaluate("chartText.find(r=>r.text==='Concurrent lane 3')")
            assert after is not None and abs(after['y']-before['label']['y']+45)<1,(before,after)
            # Horizontal zoom never changes lane height or the vertical scroll position, even across detail thresholds.
            y = after['y']
            await page.evaluate('TX.nav.fitAll()')
            for _ in range(8):
                await page.wait_for_timeout(40)
                assert abs(await page.evaluate("chartText.find(r=>r.text==='Concurrent lane 3').y")-y)<1
            original = await page.evaluate('JSON.stringify(TX.data.units)')
            await page.evaluate('TX.select(null,{keepWindow:true})')
            await page.click('#timeline-order summary')
            await page.click('[data-timeline="unit"]')
            await page.wait_for_timeout(100)
            assert await page.evaluate("chartText.every(r=>!r.text.startsWith('Concurrent lane'))")
            assert await page.evaluate("chartText.some(r=>r.text.includes('Concatenated unit time'))")
            assert await page.evaluate('''()=>{const m=TX.nav.model();return m.units.every((i,k)=>!k||m.start[i]>=m.start[m.units[k-1]]+TX.data.units[m.units[k-1]].ms);}''')
            assert original==await page.evaluate('JSON.stringify(TX.data.units)')
            ticks = await page.evaluate('TX.elapsedTicks(TX.nav.model(),16945490,16945500,1500).map(t=>t.label)')
            assert len(ticks)>5 and len(set(ticks))==len(ticks), ticks
            await page.evaluate('(i)=>TX.flame.zoomToSpan(i,0)',target)
            await page.wait_for_timeout(350)
            assert await page.evaluate('chartText.some(r=>r.text.includes("unit-02"))')
            await page.click('#timeline-order summary')
            await page.click('[data-timeline="wall"]')
            await page.wait_for_timeout(100)
            assert await page.evaluate("chartText.some(r=>r.text.startsWith('Concurrent lane'))")
            # A short chart also leaves plain wheel input as scrolling, without switching to zoom.
            await page.evaluate('TX.S.range=[999000,1001000];TX.render()')
            before = await page.evaluate('TX.nav.win().slice()')
            await page.mouse.wheel(0,-100)
            await page.wait_for_timeout(100)
            assert before==await page.evaluate('TX.nav.win()')
            assert not errors,errors
            await browser.close()
    print('Navigation: unscaled wheel, exact fold anchors, stable concurrent lanes, target zoom and line-mode scrolling passed')


if __name__=='__main__': asyncio.run(main())
