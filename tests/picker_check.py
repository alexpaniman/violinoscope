#!/usr/bin/env python3
"""Check scoped call paths, allocation previews and saved layout suggestions in the browser."""
import asyncio
import json
import subprocess
import sys
import tempfile
from pathlib import Path

from playwright.async_api import async_playwright
from browser_check import ARGS, opened
from flame_check import fixture, ROOT


def comparison(folder):
    fixture(folder)
    source = folder / 'spans.jsonl'
    with (folder / 'right.jsonl').open('w') as out:
        for line in source.read_text().splitlines():
            span = json.loads(line)
            for key in ('startTimeUnixNano', 'endTimeUnixNano'):
                span[key] = str(2 * int(span[key]))
            print(json.dumps(span), file=out)
            if span['name'] == 'Request':
                zero = dict(span, name='Observed zero', parentSpanId=span['spanId'],
                            spanId='1111000011110000', endTimeUnixNano=span['startTimeUnixNano'])
                print(json.dumps(zero), file=out)
    target = folder / 'picker.html'
    subprocess.run([sys.executable, str(ROOT/'violinoscope.py'), f'A={source}', f'B={folder/"right.jsonl"}',
                    '--group-by', 'dataset', '--unit', 'Request', '--left', 'A', '--right', 'B',
                    '-o', str(target)], check=True, capture_output=True)
    return target.as_uri()


async def main():
    with tempfile.TemporaryDirectory(prefix='violinoscope-picker-') as tmp:
        url = comparison(Path(tmp))
        async with async_playwright() as p:
            browser = await p.chromium.launch(args=ARGS)
            errors = []
            page = await opened(browser, url, errors)
            left = await page.evaluate("()=>{TX.layout.fresh();return TX.layout.add(['~pick:Left'])[0]}")
            await page.locator('[data-add]').first.click()
            menu = page.locator('#v-add')
            assert await menu.locator('.nm', has_text='Shared').count() == 0
            await menu.get_by_role('button', name='Expand Left', exact=True).click()
            await menu.locator('[data-filter]').fill('Shared')
            shared = menu.locator('.tree-row').filter(has=page.locator('[data-id="~pick:Shared"]'))
            assert await shared.count() == 2
            await shared.first.hover()
            await menu.locator('[data-measure]').select_option('ms')
            assert await shared.first.locator('.pct').all_text_contents() == ['80 ms', '160 ms']
            await shared.first.hover()
            assert await menu.locator('.path-match').count() == 2
            assert '2 matching paths' in await menu.locator('.add-preview').inner_text()
            donors = await page.evaluate("""()=>TX.layout.author.preview('Request','Shared').transfers""")
            assert {m['owner']:m['ms'] for m in donors} == {'Request':[50,100],left:[30,60]}, donors
            await shared.first.locator('input').check()
            assert await shared.last.locator('input').is_checked()
            await menu.locator('[data-do=add]').click()
            assert await page.evaluate("""id=>[...TX.layout.msOf(id)][0]""", left) == 10
            shadow = await page.evaluate("(id)=>TX.layout.author.preview(id,'Shared')", left)
            assert [s['ms'] for s in shadow['sides']] == [0, 0], shadow
            assert [row['ms'] for row in shadow['retained']] == [[30, 60]], shadow
            await page.evaluate("""()=>{const id=TX.layout.configuredChildren('Request').find(id=>TX.layout.spanName(id)==='Shared');
              const p=TX.layout.author.preview('Request',id,true);window.returned=p.transfers;TX.layout.remove([id]);}""")
            assert await page.evaluate("window.returned") == donors
            assert await page.evaluate("id=>TX.layout.msOf(id)[0]",left) == 40
            zero = await page.evaluate("TX.layout.author.preview('Request','Observed zero').sides")
            assert zero[0] is None and zero[1]['ms'] == 0, zero
            await page.evaluate("(id)=>{TX.layout.hide(id);TX.edit.openAdd('Request',{left:100,top:300,right:100,bottom:300},'hidden')}",left)
            await menu.locator(f'[data-id="{left}"]').check()
            await menu.locator('[data-do=add]').click()
            before = await page.evaluate("TX.layout.state()")
            expected = await page.evaluate("TX.layout.author.suggest()")
            assert expected['main']['children'] and expected == await page.evaluate("TX.layout.author.suggest()")
            await page.click('#layouts')
            await page.click('[data-layout-suggest]')
            assert expected == await page.evaluate("TX.layout.state()")
            await page.locator('[data-layout-load]').first.click()
            assert before == await page.evaluate("TX.layout.state()")
            assert await page.evaluate("TX.layout.check()")
            await page.evaluate("()=>{for(const id of Object.keys(TX.S.side))TX.S.side[id]='marker';TX.render()}")
            assert await page.evaluate("TX.layout.author.forest('Request').some(row=>row.name==='Left')")
            assert await page.evaluate("TX.layout.author.suggest().main.children.length>0")
            assert await page.evaluate("TX.layout.author.preview('Request','Shared').sides") == [None,None]
            assert not errors, errors
            await browser.close()
    print('Tree, duplicate paths, left/right time transfers, removal, missing/zero, and saved suggestions passed')


if __name__ == '__main__':
    asyncio.run(main())
