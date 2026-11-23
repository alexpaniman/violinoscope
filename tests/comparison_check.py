#!/usr/bin/env python3
"""Check comparison arithmetic, curves and saved presets through the offline viewer."""
import asyncio
import json
from pathlib import Path
import subprocess
import sys
import tempfile

from playwright.async_api import async_playwright

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'tools'))
from check_report import ARGS


def make_report(path):
    spec = {'format': 'violinoscope-report', 'version': 2, 'unit': 'Request',
            'layout': 'layout.json', 'options': {'label_attr': 'query.name'}, 'inputs': [],
            'views': [{'id': 'base', 'name': 'Base', 'left': ['M'], 'right': ['P'], 'leftOutlines': ['A']}]}
    preset = {'format': 'violinoscope-layout', 'version': 5, 'unit': 'Request',
              'tree': {'id': 'Request', 'span': 'Request', 'open': True,
                       'children': [{'id': 'parse', 'span': 'Parse'}, {'id': 'new', 'span': 'New'}]}}
    (path / 'layout.json').write_text(json.dumps(preset))
    for group, runs in [('M', [('q1', 10), ('q1', 30), ('q2', 60), ('old', 80)]),
                        ('P', [('q1', 12), ('q2', 30), ('q2', 50), ('new', 80)]),
                        ('A', [('q1', 15), ('q2', 35), ('q3', 25)]),
                        ('Other', [('q1', 90), ('q2', 80)])]:
        spans = []
        for i, (label, ms) in enumerate(runs, 1):
            root = {'name': 'Request', 'traceId': f'{i:032x}', 'spanId': '1'*16,
                    'startTimeUnixNano': '1000000000', 'endTimeUnixNano': str(1000000000+ms*1000000),
                    'attributes': [{'key': 'query.name', 'value': {'stringValue': label}}]}
            spans.extend([root, {**root, 'name': 'Parse', 'parentSpanId': root['spanId'], 'spanId': '2'*16,
                                 'endTimeUnixNano': str(1000000000+ms*500000)}])
            if group == 'P':
                spans.append({**root, 'name': 'New', 'parentSpanId': root['spanId'], 'spanId': '3'*16,
                              'endTimeUnixNano': root['startTimeUnixNano']})
        filename = group+'.json'
        (path / filename).write_text(json.dumps({'resourceSpans': [{'scopeSpans': [{'spans': spans}]}]}))
        spec['inputs'].append({'id': group, 'path': filename, 'workload': 'other' if group == 'Other' else 'common'})
    (path / 'report.json').write_text(json.dumps(spec))
    subprocess.run([sys.executable, str(ROOT/'violinoscope.py'), '--report', str(path/'report.json'),
                    '-o', str(path/'comparison.html')], check=True, capture_output=True)
    return (path/'comparison.html').as_uri()


async def check(browser, path):
    page = await browser.new_page()
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    await page.goto(make_report(path))
    await page.wait_for_function('window.TX?.violins?.G')
    select = page.locator('#comparison-presets')
    assert await select.input_value() == 'view:base'
    assert await page.locator('#legend select').count() == 4
    assert await page.locator('#report-views,#report-info').count() == 0
    await page.get_by_role('button', name='Time', exact=True).click()
    await page.evaluate("TX.setFactor('parse',0.5)")
    await page.wait_for_function("TX.violins.G.p.simulated && TX.violins.G.p.outlines.length === 1")
    curves = await page.locator('#v-under path').evaluate_all("""paths => paths.filter(p=>['A','What-if · A'].includes(p.textContent))
      .map(p=>[p.textContent,p.getAttribute('stroke'),p.hasAttribute('stroke-dasharray')])""")
    assert curves and any(name == 'A' and not dashed for name, _, dashed in curves)
    assert any(name == 'What-if · A' and dashed for name, _, dashed in curves)
    assert len({color for _, color, _ in curves}) == 1
    await page.locator('#whatif-clear').click()
    await page.get_by_role('button', name='Spans', exact=True).click()
    await page.get_by_role('button', name='Compare', exact=True).click()
    assert await page.locator('#comparison svg').is_visible()
    assert '2 matched · 1 left only · 1 right only' in await page.locator('.compare-tools').inner_text()
    def close_enough(a, b):
        return all(abs(x-y)<1e-9 for x,y in zip(a,b,strict=True))
    values = await page.evaluate("""() => {
      const c=TX.comparison.selection(), v=[...TX.comparison.paths(c.pairs).nodes.values()].find(n=>n.name==='Request').value;
      return [v.left,v.right,v.delta,v.speed,v.count];
    }""")
    assert close_enough(values, [40,26,-14,40/26,2]), values
    await page.get_by_label('A', exact=True).select_option('left')
    pooled = await page.evaluate("""() => {
      const c=TX.comparison.selection(), v=TX.comparison.phase(TX.layout.rootKey(),c.pairs);
      return [v.left,v.right,v.count];
    }""")
    assert close_enough(pooled, [((10+30+15)/3+(60+35)/2)/2, 26, 2]), pooled
    await page.get_by_label('A', exact=True).select_option('leftOutlines')
    await page.get_by_label('P', exact=True).select_option('off')
    await page.get_by_label('Other', exact=True).select_option('right')
    await page.locator('[data-prof=compare]').click()
    assert '0 matched · 3 left only · 2 right only' in await page.locator('.compare-tools').inner_text()
    await select.select_option('view:base')
    await page.locator('[data-prof=compare]').click()
    await page.locator('g[data-node]').first.click()
    await page.get_by_role('button', name='Up one level').click()
    await page.get_by_label('Comparison display').select_option('table')
    assert '−14 ms' in await page.locator('#comparison tbody').inner_text()
    new = page.locator('#comparison tr').filter(has=page.locator('td', has_text='New'))
    assert await new.locator('td').all_inner_texts() == ['New','N/A','0 ms','N/A','N/A','0']
    await page.get_by_label('Comparison dataset').select_option('A')
    assert 'A' in await page.locator('#comparison thead').inner_text()
    await page.get_by_label('Matched query').select_option(index=1)
    assert '1 matched' in await page.locator('.compare-tools').inner_text()
    await page.get_by_label('Matched query').select_option('')
    await page.get_by_label('Comparison display').select_option('graph')
    assert await select.input_value() == 'custom'
    async def named(action, name):
        page.once('dialog', lambda dialog: dialog.accept(name))
        await select.select_option(action)
    await named('new','Graph')
    saved = await select.input_value()
    await named('copy','Copy')
    copy = await select.input_value()
    assert saved != copy
    await named('rename','My copy')
    await select.select_option('up')
    assert await select.locator('option').nth(2).inner_text() == 'My copy'
    await select.select_option('down')
    await page.get_by_label('P',exact=True).select_option('rightOutlines')
    assert await page.locator('[data-prof=compare]').is_disabled()
    await page.get_by_label('A',exact=True).select_option('right')
    await select.select_option('update')
    await select.select_option(saved)
    assert await page.get_by_label('P',exact=True).input_value() == 'right'
    assert await page.locator('#comparison').is_visible()
    await page.reload()
    await page.wait_for_function('window.TX?.violins?.G')
    assert await select.input_value() == saved
    await select.select_option(copy)
    assert await page.get_by_label('A',exact=True).input_value() == 'right'
    page.once('dialog', lambda dialog: dialog.accept())
    await select.select_option('delete')
    assert not await select.locator('option',has_text='My copy').count()
    blob = await page.evaluate("async () => (await TX.download.build()).text()")
    (path/'copy.html').write_text(blob)
    await page.goto((path/'copy.html').as_uri())
    await page.wait_for_function('window.TX?.violins?.G')
    assert await page.get_by_label('P',exact=True).input_value() == 'rightOutlines'
    assert await select.locator('option',has_text='Graph').count()
    assert not errors, errors
    await page.close()


async def main():
    with tempfile.TemporaryDirectory() as directory:
        async with async_playwright() as p:
            browser = await p.chromium.launch(args=ARGS)
            await check(browser,Path(directory))
            await browser.close()
    print('Comparison graph, phase table, outlines, preset library and offline export passed')


if __name__ == '__main__':
    asyncio.run(main())
