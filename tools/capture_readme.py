#!/usr/bin/env python3
"""Capture the Clang and checkout walkthroughs from the actual offline viewer."""
import argparse
import asyncio
from pathlib import Path
import subprocess
import sys
import tempfile

from playwright.async_api import async_playwright

ROOT = Path(__file__).resolve().parents[1]


async def capture(args):
    out = Path(args.output)
    out.mkdir(parents=True, exist_ok=True)
    errors = []
    async with async_playwright() as p:
        browser = await p.chromium.launch(args=[
            '--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--ignore-gpu-blocklist',
        ])
        page = await browser.new_page(viewport={'width': 1344, 'height': 740}, device_scale_factor=2,
                                      color_scheme='dark', reduced_motion='reduce')
        await page.context.set_offline(True)
        page.on('pageerror', lambda error: errors.append(str(error)))
        await page.goto(Path(args.report).resolve().as_uri())
        await page.wait_for_function(
            'window.TX && TX.layout.ready && TX.violins.G && TX.chunksLoaded() === TX.chunkCount',
            timeout=120000,
        )
        await page.evaluate('document.fonts.ready')
        await page.evaluate('TX.checkLayout = true; TX.layout.check()')

        async def settle():
            await page.wait_for_function('!TX.viewLoader.busy && !TX.setup.preparing')
            await page.evaluate('new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))')

        async def shot(name, clip=None):
            await page.mouse.move(1, 1)
            await settle()
            assert await page.locator('#tip').is_hidden(), f'Unexpected tooltip over {name}'
            await page.screenshot(path=str(out / f'{name}.png'), clip=clip, animations='disabled')

        # Fold two branches to keep the overview legible at README width.
        await page.evaluate("""() => {
            for (const {id, label} of TX.violins.G.p.cols)
                if (['Optimization', 'Full front end'].includes(label)) TX.layout.collapse(id);
        }""")
        await page.wait_for_function("""() => {
            const g = TX.violins.G;
            return g.layoutVersion === TX.layout.version && g.pts.length === g.n
                && !document.getElementById('v-dots').hidden;
        }""")
        await shot('clang-phases')
        await page.click('#range-chip')
        await page.wait_for_function('!TX.range.preparing')
        card = await page.locator('#rangecard').bounding_box()
        await shot('clang-time', card)
        await page.click('#range-chip')

        unit = await page.evaluate('(name) => TX.data.units.findIndex(u => u.l === name)', args.unit)
        if unit < 0:
            raise ValueError(f'Compilation not found: {args.unit}')
        await page.set_viewport_size({'width': 1200, 'height': 600})
        await page.evaluate("i => { TX.go('timeline', 'waterfall'); TX.select(i); }", unit)
        await page.locator('.tl-row.sel').first.wait_for()
        await page.click('[data-level=none]')
        for _ in range(2):
            await page.click('[data-level=more]')
        # Keep the front-end calls folded; show the two main back-end stages.
        frontends = page.locator('.tl-row.sel').filter(has=page.locator('.nm', has_text='Frontend')).filter(
            has=page.locator('[data-fold][aria-expanded=true]'))
        while await frontends.count():
            await frontends.first.locator('[data-fold]').click()
        await page.evaluate('TX.timeline.selectionChanged(false)')
        await page.locator('.tl-row.sel .nm', has_text='CodeGenPasses').first.wait_for()
        # Selection scrolls and replaces the virtual rows on the next frame.
        await settle()
        bottom = await page.locator('.tl-row.sel').last.evaluate('row => row.getBoundingClientRect().bottom')
        await shot('clang-waterfall', {'x': 0, 'y': 0, 'width': 1200, 'height': bottom + 4})

        await page.set_viewport_size({'width': 1200, 'height': 440})
        await page.click('[data-tl=chart]')
        await shot('clang-flame-chart')
        await page.click('[data-tab=profile]')
        await page.click('[data-prof=flame]')
        await page.wait_for_function('!TX.viewLoader.busy')
        await shot('clang-flame-graph')

        with tempfile.TemporaryDirectory() as tmp:
            checkout = Path(tmp) / 'checkout.html'
            subprocess.run([sys.executable, ROOT / 'examples/setup/checkout.py', '-o', checkout], check=True)
            await page.set_viewport_size({'width': 784, 'height': 500})
            await page.goto(checkout.as_uri())
        await page.wait_for_function('window.TX?.layout?.ready')
        await page.click('#open-setup')
        labels = page.locator('.setup-path-label')
        await labels.filter(has_text='Catalog client').click()
        assert await page.inner_text('#setup-skip') == 'Remove level'
        last = await page.locator('.setup-path-row').last.bounding_box()
        await shot('checkout-setup', {'x': 0, 'y': 0, 'width': 784, 'height': last['y'] + last['height'] + 14})
        await page.click('#setup-skip')
        await labels.filter(has_text='Card payment').drag_to(labels.filter(has_text='Pay by card'))
        await page.wait_for_function('!TX.setup.busy && !TX.setup.dirty')
        await page.click('[data-tab=violins]')
        await page.click('[data-phase-view=table]')
        payment = page.locator('#phase-overview [data-phase=pay] td.phase-group')
        assert await payment.all_text_contents() == ['52 ms', '52 ms']
        top = (await page.locator('#phase-overview thead').bounding_box())['y'] - 6
        last = await page.locator('#phase-overview tbody td.phase-ratio').last.bounding_box()
        await shot('checkout-times', {'x': 0, 'y': top, 'width': last['x'] + last['width'] + 16,
                                      'height': last['y'] + last['height'] + 14 - top})
        assert not errors, errors
        print(f'Captured seven views including {args.unit} and checkout without JavaScript errors.')
        await browser.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('report', nargs='?', default=ROOT / 'docs/clang.html')
    parser.add_argument('--output', default=ROOT / 'docs')
    parser.add_argument('--unit', default='PassBuilder.cpp')
    asyncio.run(capture(parser.parse_args()))
