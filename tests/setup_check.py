"""Use the real picker fixture to edit, compare, save and undo path matches."""
import asyncio
import json
import random
import subprocess
import sys
import tempfile
from pathlib import Path
from playwright.async_api import async_playwright
from browser_check import ARGS, opened
from picker_check import comparison
from flame_check import ROOT, Trace


async def modal_input(page):
    # The recording stage delegates pointer events by coordinates. A modal
    # inside it used to send the same click and wheel to the violin or flame.
    await page.evaluate("""()=>{
      window.chartEvents=[];
      for (const api of [TX.violins,TX.flame]) for (const name of ['move','down','up','click','dbl','wheel']) {
        const original=api[name];
        if (original) api[name]=(...args)=>{
          if (document.querySelector('#path-setup').open) chartEvents.push(name);
          return original(...args);
        };
      }
    }""")
    for view in ('violins','profile'):
        await page.evaluate("v=>TX.go(v,v==='profile'?'flame':'violins')",view)
        await page.click('#open-setup')
        dialog=page.locator('#path-setup')
        before=await dialog.bounding_box()
        row=page.locator('#setup-source [aria-level="2"]').first
        await row.click()
        assert await dialog.bounding_box()==before
        assert await page.evaluate("document.activeElement?.matches('#setup-source [aria-selected=true]')")
        await page.keyboard.press('ArrowDown')
        assert await page.evaluate("document.activeElement?.closest('#setup-source')!==null")
        await page.keyboard.press('Enter')
        await page.locator('#setup-search').dblclick()
        await page.mouse.wheel(0,120)
        await page.wait_for_timeout(40)
        await page.keyboard.press('Escape')
        assert not await dialog.is_visible()
        assert await page.evaluate("document.activeElement.id")== 'open-setup'
    await page.evaluate("TX.go('violins')")
    await page.click('#open-setup')
    viewport=page.viewport_size
    await page.set_viewport_size({'width':320,'height':568})
    touch=await page.context.new_cdp_session(page)
    await touch.send('Emulation.setTouchEmulationEnabled',{'enabled':True})
    bounds=await page.locator('#setup-source [aria-level="2"]').first.bounding_box()
    point={'x':bounds['x']+bounds['width']/2,'y':bounds['y']+bounds['height']/2}
    await touch.send('Input.dispatchTouchEvent',{'type':'touchStart','touchPoints':[point]})
    await touch.send('Input.dispatchTouchEvent',{'type':'touchEnd','touchPoints':[]})
    await page.wait_for_selector('#setup-target',state='visible')
    assert not await page.locator('#setup-source').is_visible()
    await page.locator('[data-setup-pane="0"]').click()
    await page.wait_for_selector('#setup-source [aria-selected=true]')
    footer=await page.locator('#setup-apply').bounding_box()
    assert footer['y']+footer['height']<=568
    await touch.send('Emulation.setTouchEmulationEnabled',{'enabled':False})
    await touch.detach()
    await page.get_by_role('button',name='Cancel',exact=True).click()
    await page.set_viewport_size(viewport)
    assert await page.evaluate('chartEvents')==[]


async def review_paths(browser, folder, errors):
    for dataset in ('A','B'):
        trace=Trace(random.Random(0),0)
        base=1_700_000_000_000_000_000
        def add(name,parent,start,end):
            return trace.span(name,parent,base+start*1000,base+end*1000)
        unit=add('Request','',0,100)
        parent=add('Wrapper',unit,0,50) if dataset=='A' else unit
        sql=add('SQL',parent,5,45)
        add('Parse',sql,6,40)
        add('Same',unit,52,52)
        add('Old extra' if dataset=='A' else 'Own only',unit,60,65)
        (folder/f'{dataset}.jsonl').write_text(''.join(json.dumps(s)+'\n' for s in trace.spans))
    target=folder/'review.html'
    subprocess.run([sys.executable,str(ROOT/'violinoscope.py'),f'A={folder/"A.jsonl"}',f'B={folder/"B.jsonl"}',
                   '--group-by','dataset','--unit','Request','--left','A','--right','B','-o',str(target)],
                   check=True,capture_output=True)
    page=await opened(browser,target.as_uri(),errors)
    await modal_input(page)
    badge=page.locator('#setup-badge')
    assert await badge.text_content()=='7'
    assert await page.locator('#open-setup').get_attribute('data-accent') is None
    recorded=await page.evaluate('JSON.stringify(TX.recordedChunk(0))')
    await page.click('#open-setup')
    assert await page.locator('#setup-reference').input_value()=='B'
    row=lambda name: page.locator('#setup-source [data-path]').filter(has=page.get_by_text(name,exact=True))
    assert not await row('Same').count()
    await row('Wrapper').click()
    await page.click('#setup-skip')
    assert await page.locator('#setup-undo').is_enabled()
    await page.click('#setup-undo')
    assert await page.locator('#setup-apply').is_disabled()
    assert await page.locator('#setup-from').text_content()=='Request / Wrapper'
    await page.click('#setup-skip')
    assert not await row('Parse').count()
    assert await page.locator('#setup-filter').inner_text()=='Unmatched (1)'
    await row('Old extra').click()
    await page.fill('#setup-search','Old extra')
    await page.fill('#setup-target-search','Own only')
    await page.locator('#setup-target button[data-path]').filter(has_text='Own only').click()
    assert await page.locator('#setup-search').input_value()=='Old extra'
    assert await row('Old extra').is_visible()
    assert await row('Old extra').get_attribute('aria-selected')=='true'
    assert await page.locator('#setup-reference').input_value()=='B'
    assert await page.locator('#setup-path').input_value()=='Request / Own only'
    assert await page.locator('#setup-filter').inner_text()=='Unmatched (0)'
    await page.check('#setup-only')
    await page.click('#setup-apply')
    await page.wait_for_selector('#path-setup',state='hidden')
    assert await badge.is_hidden() and await badge.text_content()=='0'
    assert await page.locator('#open-setup').get_attribute('data-accent') is not None
    assert await page.evaluate('JSON.stringify(TX.recordedChunk(0))')==recorded
    result=await page.evaluate("""()=>{
      const r=TX.alignment.review(TX.alignment.spec,TX.S.side);
      const i=TX.data.units.findIndex(u=>u.ds==='A'), raw=TX.rawSpans(i), names=[];
      for(let j=0;j<raw.flat.length;j+=5)names.push(raw.names[raw.flat[j]]);
      return [r.shared,r.unmatched,names.sort(),TX.alignment.spec.A.admitted.length];
    }""")
    assert result==[4,0,['Own only','Parse','Request','SQL','Same'],3],result
    await page.evaluate("TX.S.side.B='marker';TX.render()")
    assert await page.locator('#open-setup').get_attribute('title')=='Set up span paths'
    await page.reload()
    await page.wait_for_function('TX.layout.ready')
    assert await badge.text_content()=='0'
    await page.close()


async def run():
    with tempfile.TemporaryDirectory() as tmp:
        folder = Path(tmp)
        url = comparison(folder)
        async with async_playwright() as driver:
            browser = await driver.chromium.launch(args=ARGS)
            errors = []
            page = await opened(browser, url, errors)
            recorded = await page.evaluate('JSON.stringify(TX.recordedChunk(0))')
            await page.click('#open-setup')
            await page.select_option('#setup-dataset', 'A')
            if await page.locator('#setup-filter').get_attribute('aria-pressed') == 'true':
                await page.click('#setup-filter')
            await page.fill('#setup-search', 'Alpha')
            await page.locator('#setup-source button[data-path]').filter(has_text='Alpha').first.click()
            await page.click('#setup-same')
            choices=page.locator('#setup-target [data-path]').filter(has=page.get_by_text('Alpha',exact=True))
            assert await choices.count()==2
            old=await page.locator('#setup-path').input_value()
            choice=choices.last if ' / '.join(json.loads(await choices.first.get_attribute('data-path')))==old else choices.first
            chosen=json.loads(await choice.get_attribute('data-path'))
            await choice.click()
            assert await page.locator('#setup-path').input_value()==' / '.join(chosen)
            assert await page.locator('#setup-reference').input_value()=='B'
            await page.keyboard.press('Control+z')
            assert await page.locator('#setup-apply').is_disabled()
            await page.fill('#setup-path','Missing the unit')
            await page.press('#setup-path','Enter')
            assert await page.locator('#setup-path').get_attribute('aria-invalid')=='true'
            assert await page.evaluate("document.activeElement.id")=='setup-path'
            await page.fill('#setup-path',old)
            await page.select_option('#setup-reference', 'B')
            await page.fill('#setup-target-search','Alpha')
            await page.locator('#setup-target button[data-path]').filter(has_text='Alpha').first.click()
            await page.fill('#setup-path', 'Request / Planning / Alpha')
            await page.click('#setup-match')
            assert await page.locator('#setup-reference').input_value()=='B'
            await page.select_option('#setup-reference','')
            assert await page.locator('#setup-target').get_by_text('Planning',exact=True).is_visible()
            await page.check('#setup-only')
            await page.click('#setup-apply')
            await page.wait_for_selector('#path-setup',state='hidden')
            assert await page.evaluate('JSON.stringify(TX.recordedChunk(0))') == recorded
            check = """()=>{
              const unit=TX.data.units.findIndex(u=>u.ds==='A'), raw=TX.rawSpans(unit);
              const paths=TX.comparison.paths().nodes;
              const node=[...paths.values()].find(n=>n.name==='Planning');
              return [raw.names.includes('Planning'),raw.tree.derived.filter(Boolean).length,
                !!node && Number.isNaN(node.value.speed), TX.recordedSpans(unit).names.includes('Planning')];
            }"""
            assert await page.evaluate(check)==[True,1,True,False]
            await page.reload()
            await page.wait_for_function('TX.layout.ready')
            assert await page.evaluate(check)==[True,1,True,False]
            data=await page.evaluate('async()=>(await TX.download.build()).text()')
            snapshot=folder/'export.html'
            snapshot.write_text(data)
            other=await opened(browser,snapshot.as_uri(),errors)
            assert await other.evaluate(check)==[True,1,True,False]
            await other.click('#open-setup')
            await other.select_option('#setup-dataset','A')
            await other.click('#setup-rules summary')
            await other.locator('#setup-rules [data-remove]').click()
            await other.uncheck('#setup-only')
            await other.click('#setup-apply')
            await other.wait_for_selector('#path-setup',state='hidden')
            assert await other.evaluate('TX.chunk(0)===TX.recordedChunk(0)')
            await review_paths(browser,folder,errors)
            assert not errors,errors
            await browser.close()
    print('Setup: cross-dataset match, preview, strict mode, raw recording, reload, portable export and removal passed')


if __name__=='__main__':
    asyncio.run(run())
