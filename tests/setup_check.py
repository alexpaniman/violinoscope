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
    assert not await row('Parse').count()
    assert await page.locator('#setup-filter').inner_text()=='Unmatched (1)'
    await row('Old extra').click()
    await page.fill('#setup-path','Request / Own only')
    await page.click('#setup-match')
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
            await page.select_option('#setup-reference', 'B')
            await page.locator('#setup-target button[data-path]').filter(has_text='Alpha').first.click()
            await page.fill('#setup-path', 'Request / Planning / Alpha')
            await page.click('#setup-match')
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
