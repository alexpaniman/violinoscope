"""Use the real picker fixture to edit, compare, save and undo path matches."""
import asyncio
import tempfile
from pathlib import Path
from playwright.async_api import async_playwright
from browser_check import ARGS, opened
from picker_check import comparison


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
            await other.click('#setup-rules summary')
            await other.locator('#setup-rules [data-remove]').click()
            await other.uncheck('#setup-only')
            await other.click('#setup-apply')
            await other.wait_for_selector('#path-setup',state='hidden')
            assert await other.evaluate('TX.chunk(0)===TX.recordedChunk(0)')
            assert not errors,errors
            await browser.close()
    print('Setup: cross-dataset match, preview, strict mode, raw recording, reload, portable export and removal passed')


if __name__=='__main__':
    asyncio.run(run())
