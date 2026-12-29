#!/usr/bin/env python3
"""Exercise depth independently of cardinality in the real offline viewer."""
import asyncio
import json
from pathlib import Path
import subprocess
import sys
import tempfile

from playwright.async_api import async_playwright

from browser_check import ARGS, opened


ROOT = Path(__file__).resolve().parents[1]
DEPTH = 12000


def fixture(folder):
    source = folder / 'calls.jsonl'
    with source.open('w') as stream:
        index = 0

        def span(name, parent, start, end):
            nonlocal index
            index += 1
            row = {'name': name, 'spanId': f'{index:016x}', 'traceId': 'c' * 32,
                   'startTimeUnixNano': str(start), 'endTimeUnixNano': str(end)}
            if parent:
                row['parentSpanId'] = f'{parent:016x}'
            stream.write(json.dumps(row) + '\n')
            return index

        root = parent = span('Request', None, 0, 150_000_000)
        for i in range(1, DEPTH):
            parent = span(f'Frame {i}', parent, i * 100, 90_000_000 - i * 100)
        span('Last', parent, DEPTH * 100, 90_000_000 - DEPTH * 100)
        # One literal name must be distinct from two joined components.
        span('A\x01B', root, 90_000_000, 91_000_000)
        branch = span('A', root, 91_000_000, 92_000_000)
        span('B', branch, 91_000_000, 92_000_000)
        for i in range(4096):
            start = 100_000_000 + i*10_000
            span(f'Slice {i:04}', root, start, start + 10_000)
    out = folder / 'deep.html'
    subprocess.run([sys.executable, str(ROOT / 'violinoscope.py'), str(source), '--unit', 'Request',
                    '-o', str(out)], check=True, capture_output=True)
    return out.as_uri()


async def deep_views(page):
    await page.click('#range-chip')
    await page.locator('#range-svg .band-label').first.wait_for()
    assert await page.evaluate('TX.layout.breakdown().labels.length') >= DEPTH
    await page.keyboard.press('Escape')
    await page.evaluate("""()=>{
      TX.layout.fresh(); TX.S.treeLevel=Infinity; TX.S.tableTree=true; TX.go('spans');
    }""")
    keys = await page.evaluate("""()=>TX.profile.tree().nodes
      .filter(n=>['B','A\\u0001B'].includes(n.name)).map(n=>n.path)""")
    assert len(set(keys)) == 2, keys
    await page.keyboard.press('/')
    await page.fill('#find-input', 'Last')
    await page.locator('#spans').evaluate('el=>el.scrollTop=el.scrollHeight')
    await page.locator('#spans tr[data-name=Last]').wait_for()
    assert await page.locator('#spans tbody tr').count() < 60
    await page.evaluate("TX.S.slabColors.profile='through'")
    for direction, name, depth in [('flame', None, DEPTH), ('callers', 'Last', DEPTH),
                                   ('callees', 'Frame 1', DEPTH-1)]:
        actual = await page.evaluate("""([mode,name])=>{
          TX.spans.pick(name);TX.go('profile',mode);
          const h=TX.flame.profileModel();
          TX.flameGeometry.phaseStrip(h.sync,h);
          return h.sync.maxDepth;
        }""", [direction, name])
        assert actual == depth, (direction, actual)
    await page.click('#open-setup')
    await page.keyboard.press('/')
    await page.fill('#find-input', 'Last')
    label = page.locator('.setup-path-label', has_text='Last')
    await label.wait_for()
    assert (await label.get_attribute('title')).endswith('Frame 11999 / Last')
    assert 0 < await page.locator('.setup-path-row').count() < 50
    await label.press('F2')
    assert await page.input_value('#setup-name') == 'Last'
    await page.press('#setup-name', 'Escape')
    await page.keyboard.press('/')
    await page.fill('#find-input', '')
    await page.click('#setup-expand')
    await page.wait_for_function('!TX.setup.preparing')
    await page.locator('#setup-paths').evaluate('el=>el.scrollTop=el.scrollHeight')
    await page.locator('.setup-path-label', has_text='Slice 4095').wait_for()
    assert await page.locator('.setup-path-row').count() < 50


async def picker(page):
    await page.evaluate("""()=>{
      TX.go('violins'); TX.picker.openAdd('Request',{left:100,top:200,bottom:200});
    }""")
    menu = page.locator('#v-add')
    await menu.locator('[data-mode=spans]').click()
    await menu.locator('[data-filter]').fill('Last')
    assert await menu.get_by_text('Last', exact=True).is_visible()
    await menu.locator('[data-mode=flame]').click()
    await menu.locator('[data-slab]').filter(has_text='Last').wait_for()
    assert 0 < await menu.locator('[data-slab]').count() < 50

    await menu.locator('[data-filter]').fill('Slice ')
    for _ in range(6):
        await menu.locator('[data-graph-zoom="2"]').click()
    await menu.locator('.picker-plot canvas').wait_for()
    assert await menu.locator('[data-slab]').count() < 40
    x, y = await menu.locator('.picker-plot').evaluate("""el=>{
      const list=el.closest('.add-list').getBoundingClientRect();
      return [list.left+list.width*.43,el.getBoundingClientRect().top+11];
    }""")
    await page.mouse.move(x, y)
    hit = '([x,y])=>document.elementFromPoint(x,y)?.closest("[data-slab]")?.textContent'
    name = await page.evaluate(hit, [x, y])
    assert name and name.startswith('Slice '), name
    await page.mouse.click(x, y)
    assert await menu.locator('.add-count').inner_text() == '1 selected'
    await page.keyboard.press('ArrowRight')
    neighbor = await page.evaluate('document.activeElement.textContent')
    assert int(neighbor.split()[-1]) == int(name.split()[-1])+1, (name, neighbor)
    await page.keyboard.press('Enter')
    assert await menu.locator('.add-count').inner_text() == '2 selected'
    # Scroll out of the virtual screen and return, then reselect by touch.
    scroller = menu.locator('.add-list')
    old = await scroller.evaluate('el=>el.scrollLeft')
    await scroller.evaluate('el=>el.scrollLeft+=850')
    await page.wait_for_function("""old=>parseFloat(document.querySelector('.picker-plot canvas')
        .style.transform.split('(')[1])>old+400""", arg=old)
    await scroller.evaluate('(el,old)=>el.scrollLeft=old', old)
    await page.wait_for_function("""old=>parseFloat(document.querySelector('.picker-plot canvas')
        .style.transform.split('(')[1])<old""", arg=old)
    session = await page.context.new_cdp_session(page)
    await session.send('Emulation.setTouchEmulationEnabled', {'enabled': True})
    for event, points in [('touchStart', [{'x': x, 'y': y}]), ('touchEnd', [])]:
        await session.send('Input.dispatchTouchEvent', {'type': event, 'touchPoints': points})
    await menu.get_by_text('1 selected', exact=True).wait_for(timeout=4000)
    await session.detach()
    await menu.locator('[data-do=add]').click()
    actual = await page.evaluate('TX.layout.state().main.children[0].span')
    assert actual == neighbor, (name, neighbor, actual, x, y)


async def main():
    errors = []
    with tempfile.TemporaryDirectory() as tmp:
        async with async_playwright() as pw:
            browser = await pw.chromium.launch(args=ARGS)
            page = await opened(browser, fixture(Path(tmp)), errors)
            page.set_default_timeout(6000)
            await deep_views(page)
            await picker(page)
            await browser.close()
    assert not errors, errors
    print('12,000 nested calls and 4,096 narrow picker paths passed')


if __name__ == '__main__':
    asyncio.run(main())
