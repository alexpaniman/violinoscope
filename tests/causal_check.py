#!/usr/bin/env python3
"""Generic spawn/wait spans across conversion, allocation and the waterfall."""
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

ROOT = Path(__file__).resolve().parents[1]


async def dense_waterfall(browser, folder, errors):
    trace = Trace(random.Random(101), 101)
    root = trace.span('Request', '', 0, 100_000_000)
    for i in range(5000):
        trace.span('Step', root, i*20_000, i*20_000+10_000)
    source, target = folder/'dense.jsonl', folder/'dense.html'
    source.write_text(''.join(json.dumps(s)+'\n' for s in trace.spans))
    subprocess.run([sys.executable, str(ROOT/'violinoscope.py'), str(source), '-o', str(target)],
                   capture_output=True, check=True)
    page = await opened(browser, target.as_uri(), errors)
    await page.evaluate("""()=>{
      TX.layout.add(['~pick:Step'],TX.layout.rootKey());
      TX.S.slabColors.timeline='through';
      TX.go('timeline','waterfall');
    }""")
    row = page.locator('.tl-row.root')
    await row.locator('canvas.tl-critical').wait_for()
    assert await row.locator('.tl-critical').count() == 1
    assert await row.locator('.tl-bar canvas').count() == 1
    assert len(await row.inner_html()) < 4000
    result = await row.evaluate("""el=>{
      const line=el.querySelector('canvas.tl-critical');
      const image=line.getContext('2d').getImageData(0,0,line.width,1).data;
      const bar=el.querySelector('.tl-bar').getBoundingClientRect();
      let total=0;
      for(let j=3;j<image.length;j+=4) total+=image[j]/255;
      return {fraction:total/line.width*line.getBoundingClientRect().width/bar.width,
              pixels:line.width, track:el.querySelector('.tl-track').clientWidth};
    }""")
    assert abs(result['fraction']-.5) < .005, result
    assert result['pixels'] <= 2*result['track']+1
    # Zooming back in restores the exact individual positions, including
    # intervals in the middle of a root much wider than the viewport.
    await page.evaluate("TX.nav.set(45,45.1)")
    await page.wait_for_function("!document.querySelector('.tl-row.root canvas')")
    assert await row.locator('.tl-critical').count() == 5
    assert 'linear-gradient' in await row.locator('.tl-bar').evaluate("e=>e.style.background")
    await page.close()


async def main():
    errors = []
    with tempfile.TemporaryDirectory(prefix='violinoscope-causal-') as folder:
        folder = Path(folder)
        trace = Trace(random.Random(42),42)
        base = 1700000000000000000
        def span(name,parent,a,b,spawn=False):
            return trace.span(name,parent,base+a*1000000,base+b*1000000,
                              {'parent.relation':'spawn'} if spawn else None)
        root = span('Request','',0,100)
        phase = span('Prepare',root,0,60)
        job = span('Load',phase,10,55,True)
        span('Decode',job,20,30)
        wait = span('Wait',phase,30,60)
        trace.spans[-1]['links'] = [{'traceId':trace.trace_id,'spanId':job,'attributes':[
            {'key':'link.relation','value':{'stringValue':'depends_on'}}]}]
        span('Finish',root,60,100)
        file = folder/'trace.jsonl'
        file.write_text('\n'.join(map(json.dumps,trace.spans)))
        subprocess.run([sys.executable,str(ROOT/'violinoscope.py'),str(file),'-o',str(folder/'report.html')],check=True,capture_output=True)
        async with async_playwright() as p:
            browser = await p.chromium.launch(args=ARGS)
            page = await opened(browser,(folder/'report.html').as_uri(),errors)
            got = await page.evaluate('''()=>{
              const X=TX,T=X.layout,r=X.rawSpans(0),f=r.flat;
              const named=name=>Array.from({length:f.length/5},(_,k)=>k).find(k=>r.names[f[k*5]]===name);
              const phase=T.add(['~pick:Prepare'],T.rootKey())[0],wait=T.add(['~pick:Wait'],phase)[0];
              const cp=X.criticalPath(r.tree,r.flow);
              return {waitMain:r.flow.main[named('Wait')],loadMain:r.flow.main[named('Load')],
                decodeRoot:r.flow.root[named('Decode')],load:named('Load'),
                phase:T.msOf(phase)[0],wait:T.msOf(wait)[0],path:[...cp.segments],reasons:cp.reasons};
            }''')
            assert got['waitMain']==1 and got['loadMain']==0,got
            assert got['decodeRoot']==got['load'],got
            assert got['phase']==60 and got['wait']==30,got
            assert got['reasons']==[],got
            assert [got['load'],[[10000,55000]]] in got['path'],got
            await page.evaluate("TX.go('timeline','waterfall')")
            toggle = page.locator('.tl-critical-toggle')
            assert await toggle.get_attribute('aria-pressed') == 'true'
            await toggle.click()
            await page.wait_for_function("!document.querySelector('.tl-critical')")
            await toggle.click()
            await page.wait_for_function("document.querySelectorAll('.tl-critical').length>0")
            await page.click('[data-level="none"]')
            assert await page.locator('.tl-row.root .tl-critical').count()==1
            for theme in ('light', 'dark'):
                await page.emulate_media(color_scheme=theme)
                await page.evaluate('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))')
                center, color = await page.evaluate("""() => {
                  const el = document.querySelector('.tl-row.root');
                  const bar = el.querySelector('.tl-bar').getBoundingClientRect(), line = el.querySelector('.tl-critical');
                  const rect = line.getBoundingClientRect();
                  return [Math.abs(bar.y+bar.height/2-rect.y-rect.height/2),getComputedStyle(line).backgroundColor];
                }""")
                assert center <= 0.5, center
                assert color == 'rgb(255, 255, 255)', color
            widths = await page.locator('.tl-row.root').evaluate("e=>[e.querySelector('.tl-bar'),e.querySelector('.tl-critical')].map(s=>parseFloat(s.style.width))")
            assert abs(widths[0]-widths[1])<.01,widths
            await page.click('[data-level="all"]')
            before = await page.locator('.tl-row').count()
            await page.evaluate('TX.nav.set(20,40)')
            await page.wait_for_timeout(100)
            assert await page.locator('.tl-row').count()==before
            await dense_waterfall(browser, folder, errors)
            assert not errors,errors
            await browser.close()
    print('Generic causal spans: conversion, inherited flows, await allocation and critical waterfall passed')


if __name__=='__main__': asyncio.run(main())
