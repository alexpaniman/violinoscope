#!/usr/bin/env python3
"""Exercise path alignment gestures on an offline report with two distinct recordings."""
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
    for dataset in ('A','B','C'):
        trace=Trace(random.Random(0),0)
        base=1_700_000_000_000_000_000
        def add(name,parent,start,end):
            return trace.span(name,parent,base+start*1000,base+end*1000)
        unit=add('Request','',0,100)
        if dataset=='A':
            wrapper=add('Wrapper',unit,0,55)
            middle=add('Middle',wrapper,0,40)
            sql=add('SQL',middle,0,30)
            add('Independent',wrapper,40,52)
            add('Old',unit,60,78)
        else:
            sql=add('SQL',unit,0,30)
            add('New',unit,60,78)
        add('Parse',sql,2,20)
        add('Common',unit,80,98)
        add('Zero',unit,99,99)
        (folder/f'{dataset}.jsonl').write_text(''.join(json.dumps(s)+'\n' for s in trace.spans))
    target=folder/'report.html'
    subprocess.run([sys.executable,str(ROOT/'violinoscope.py'),*[f'{d}={folder/f"{d}.jsonl"}' for d in 'ABC'],
                    '--group-by','dataset','--unit','Request','--left','A','--right','B','-o',str(target)],
                   check=True,capture_output=True)
    return target.as_uri()


async def run():
    with tempfile.TemporaryDirectory() as tmp:
        folder=Path(tmp)
        async with async_playwright() as pw:
            browser=await pw.chromium.launch(args=ARGS)
            errors=[]
            p=await opened(browser,fixture(folder),errors)
            # Exercise user controls with C disabled.
            await p.evaluate("TX.S.side.C='off'; TX.render()")
            original=await p.evaluate('JSON.stringify(TX.recordedChunk(0))')
            await p.click('#open-setup')
            assert await p.locator('#open-setup').get_attribute('aria-pressed')=='true'
            assert await p.locator('#overview').is_visible()
            def slab(path):
                return p.locator('.setup-frame').and_(p.get_by_role('button',name=path+' · '))
            async def drag(source,target):
                a=await slab(source).bounding_box();b=await slab(target).bounding_box()
                x=a['x']+a['width']/2;y=a['y']+a['height']/2
                await p.mouse.move(x,y);await p.mouse.down()
                await p.mouse.move(x+6,y,steps=2)
                await p.mouse.move(b['x']+b['width']/2,b['y']+b['height']/2,steps=8)
                await p.mouse.up()
            async def apply():
                await p.click('#setup-apply')
                await p.wait_for_function("document.querySelector('#setup-hint').textContent==='Rules applied to all report views.'")
            sql='Request / SQL'
            inner='Request / Wrapper / Middle / SQL'
            assert await slab('Request / Old').get_attribute('data-fill')=='1'
            assert await slab('Request / New').get_attribute('data-fill')=='2'
            assert await slab('Request / Common').get_attribute('data-fill')=='3'
            # Navigate the graph from the keyboard, then merge by touch without a drag.
            await slab('Request / Wrapper').focus()
            await p.keyboard.press('ArrowDown')
            assert await p.evaluate("document.activeElement.title.startsWith('Request / Wrapper / Middle ·')")
            touch=await browser.new_page(has_touch=True,is_mobile=True,viewport={'width':320,'height':568})
            touch.on('pageerror',lambda e: errors.append(str(e)))
            await touch.goto(p.url)
            await touch.wait_for_function('TX.layout.ready')
            await touch.evaluate("TX.S.side.C='off'; TX.render()")
            await touch.tap('#open-setup')
            assert await touch.locator('#open-setup').evaluate('(e)=>e.getBoundingClientRect().right<=innerWidth')
            def touch_slab(path):
                return touch.locator('.setup-frame').and_(touch.get_by_role('button',name=path+' · '))
            await touch_slab('Request / Wrapper').tap()
            await touch.tap('#setup-extend')
            await touch_slab(inner).tap()
            assert await touch.locator('.setup-frame[aria-pressed=true]').count()==3
            await touch.select_option('#setup-destination',label='SQL · Right')
            assert await touch_slab(sql).get_attribute('data-fill')=='3'
            await touch.tap('#setup-undo')
            assert await touch.locator('#setup-apply').is_disabled()
            await touch.close()
            await drag('Request / Old','Request / New')
            assert await slab('Request / New').get_attribute('data-fill')=='3'
            assert not await slab('Request / Old').count()
            await p.click('#setup-undo')
            await drag('Request / Old','Request / Common')
            assert await slab('Request / Common').get_attribute('data-fill')=='3'
            await p.click('#setup-undo')
            await drag('Request / Old','Request / Wrapper')
            assert await p.locator('#setup-apply').is_disabled()
            # A custom destination creates a virtual parent. Editing that parent
            # rewrites the original mapping without introducing recorded spans.
            await slab('Request / Old').click()
            await p.select_option('#setup-destination','path')
            await p.fill('#setup-path','Request / Planning / Old')
            await p.press('#setup-path','Enter')
            await slab('Request / Planning').click()
            await p.fill('#setup-name','Build')
            await p.press('#setup-name','Enter')
            assert await slab('Request / Build / Old').count()==1
            await slab('Request / Build').click()
            await p.keyboard.press('Backspace')
            assert await slab('Request / Old').count()==1
            for _ in range(3):
                await p.click('#setup-undo')
            assert await p.locator('#setup-apply').is_disabled()
            await slab('Request / Wrapper').click()
            await slab(inner).click(modifiers=['Shift'])
            assert await p.locator('.setup-frame[aria-pressed=true]').count()==3
            await drag(inner,sql)
            assert await slab(sql).get_attribute('data-fill')=='3'
            assert await slab(sql+' / Parse').get_attribute('data-fill')=='3'
            assert await slab('Request / Wrapper / Independent').count()==1
            assert await p.locator('#setup-rules [data-rule]').count()==1
            await slab('Request / Wrapper').click()
            await p.keyboard.press('Backspace')
            assert await slab('Request / Independent').is_visible()
            await slab('Request / Common').click()
            await p.fill('#setup-name','Read / validate')
            await p.press('#setup-name','Enter')
            assert await p.locator('.setup-frame').get_by_text('Read / validate',exact=True).count()==1
            assert await p.locator('#setup-rules [data-rule]').count()==4
            await apply()
            projected="""()=>{const r=TX.alignment.review(TX.alignment.spec,TX.S.side);
              return Object.fromEntries([...r.paths].map(([id,rows])=>[id,[...rows.values()].map(s=>s.to)]));}"""
            paths=await p.evaluate(projected)
            assert ['Request','Independent'] in paths['A']
            assert ['Request','SQL','Parse'] in paths['A']
            assert ['Request','Read / validate'] in paths['B']
            assert ['Request','Common'] in paths['C']
            assert await p.evaluate('JSON.stringify(TX.recordedChunk(0))')==original
            await p.click('[data-tab=profile]')
            assert await p.evaluate("[...TX.comparison.paths().nodes.values()].some(n=>n.name==='Read / validate')")
            await p.reload()
            await p.wait_for_function('TX.layout.ready')
            assert await p.evaluate(projected)==paths
            saved=folder/'saved.html'
            saved.write_text(await p.evaluate('async()=>(await TX.download.build()).text()'))
            other=await opened(browser,saved.as_uri(),errors)
            assert await other.evaluate(projected)==paths
            await other.click('#open-setup')
            await other.locator('#setup-rules [data-rule]').first.click()
            assert await other.locator('#setup-rules [data-rule]').count()==3
            await p.click('#open-setup')
            await p.click('#setup-limits summary')
            await p.check('#setup-limits [data-id=A]')
            await apply()
            assert await p.evaluate('TX.alignment.spec.A.only')
            await p.fill('#setup-find','Request / Zero')
            assert 'Zero' in await p.locator('#setup-selected').inner_text()
            assert (await p.evaluate('TX.setup.window()'))!=[0,1]
            await p.click('#setup-fit')
            assert await p.evaluate('TX.setup.window()')==[0,1]
            assert not errors,errors
            await browser.close()
    print('Setup flame graph: presence, drag, chain merge, shared rename, promotion, strict filtering, undo, zoom, reload and offline export passed')


if __name__=='__main__':
    asyncio.run(run())
