#!/usr/bin/env python3
"""Picker accounting order, quiet markers, filtering and virtualized selection."""
import asyncio
import tempfile
from pathlib import Path
from playwright.async_api import async_playwright
from browser_check import ARGS, opened
from flame_check import fixture


async def ready(page):
    await page.wait_for_selector('#v-add [data-id]')


async def check_rows(page, parent):
    await ready(page)
    await page.evaluate('''parent => {
      const expected = TX.layout.candidates(parent), positions = new Map(expected.map((r,i) => [r.id,i]));
      let previous = -1;
      for (const label of document.querySelectorAll('#v-add .add-row:not(.all)')) {
        const id = label.querySelector('[data-id]').dataset.id, at = positions.get(id), row = expected[at];
        if (!(at > previous)) throw Error('Picker order differs from accounting order');
        previous = at;
        if (!!label.querySelector('.add-uncounted') !== !row.counted) throw Error('Wrong accounting marker');
        if (label.getBoundingClientRect().height !== 28) throw Error('Virtual row height changed');
      }
    }''', parent)


async def main():
    errors = []
    with tempfile.TemporaryDirectory(prefix='violinoscope-picker-') as tmp:
        url = fixture(Path(tmp))
        async with async_playwright() as p:
            browser = await p.chromium.launch(args=ARGS)
            page = await opened(browser, url, errors)
            await page.emulate_media(color_scheme='dark')
            left = await page.evaluate("() => { TX.layout.fresh(); return TX.layout.add(['~pick:Left'])[0]; }")
            await page.locator('[data-add]').first.click()
            await check_rows(page, 'Request')
            # Shared (80%) takes some of Left's time; Right (60%) only uses the remainder.
            assert await page.locator('#v-add .add-row:not(.all) .nm').first.inner_text() == 'Right'
            await page.fill('#v-add [data-filter]', 'Shared')
            await ready(page)
            assert await page.locator('#v-add .add-uncounted').count() == 0
            assert 'Already counted' in await page.locator('#v-add .add-row:not(.all)').get_attribute('title')
            await page.locator('#v-add [data-id]').check()
            await page.fill('#v-add [data-filter]', 'Right')
            await ready(page)
            assert await page.locator('#v-add .add-uncounted').inner_text() == 'uncounted'
            await page.locator('#v-add [data-id]').check()
            assert await page.locator('#v-add .add-count').inner_text() == '2 selected'
            await page.click('#v-add [data-do="add"]')
            assert await page.evaluate('(id) => TX.layout.msOf(id)[0]', left) == 10
            await page.keyboard.press('Control+z')
            assert await page.evaluate('(id) => TX.layout.msOf(id)[0]', left) == 40
            await page.locator('[data-add]').first.click()
            await check_rows(page, 'Request')
            # Hidden phases retain accounting; all 48 deeper rows remain counted.
            await page.evaluate('(id) => TX.layout.hide(id)', left)
            await page.fill('#v-add [data-filter]', 'Deep')
            await ready(page)
            assert await page.locator('#v-add .add-uncounted').count() == 0
            await page.locator('#v-add [data-all]').check()
            assert await page.locator('#v-add .add-count').inner_text() == '48 selected'
            await page.locator('#v-add .add-list').evaluate('el => el.scrollTop = el.scrollHeight')
            await page.wait_for_function("Array.from(document.querySelectorAll('#v-add .nm')).some(el => el.textContent === 'Deep 47')")
            await check_rows(page, 'Request')
            assert await page.locator('#v-add [data-id]:not(:checked)').count() == 0
            await page.press('#v-add [data-filter]', 'Escape')
            # Within Left, its remainder is uncounted, regardless of being hidden.
            await page.evaluate('(id) => TX.edit.openAdd(id,{left:100,top:300,right:100,bottom:300})', left)
            await check_rows(page, left)
            assert await page.locator('#v-add .add-uncounted').count() == await page.locator('#v-add [data-id]').count()
            await page.press('#v-add [data-filter]', 'Escape')
            await page.evaluate("TX.edit.openAdd('Request',{left:100,top:300,right:100,bottom:300},'hidden')")
            await ready(page)
            assert await page.locator('#v-add .add-uncounted').count() == 0
            assert await page.evaluate('TX.layout.check()')
            assert not errors, errors
            await browser.close()
    print('Picker accounting order, markers, filtering, selection, scrolling and hidden scopes passed')


if __name__ == '__main__':
    asyncio.run(main())
