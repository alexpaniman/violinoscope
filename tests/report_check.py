#!/usr/bin/env python3
"""Fixed view settings and absent-versus-recorded-zero measurements in the browser."""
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


async def main():
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp)
        root = {'name': 'R', 'traceId': '1' * 32, 'spanId': '2' * 16,
                'startTimeUnixNano': '1000000000', 'endTimeUnixNano': '1010000000'}
        zero = {**root, 'name': 'Zero', 'spanId': '3' * 16, 'parentSpanId': root['spanId'],
                'endTimeUnixNano': root['startTimeUnixNano']}
        (path / 'spans.json').write_text(json.dumps({'resourceSpans': [{'scopeSpans': [{'spans': [root, zero]}]}]}))
        preset = {'format': 'violinoscope-layout', 'version': 5, 'unit': 'R', 'name': 'Human',
                  'tree': {'id': 'R', 'span': 'R', 'open': True, 'children': [
                      {'id': 'zero', 'span': 'Zero'}, {'id': 'absent', 'span': 'Absent'}]},
                  'view': {'mode': 'ms', 'linear': True, 'axisMs': [0, 25], 'range': [0, 50]}}
        (path / 'layout.json').write_text(json.dumps(preset))
        manifest = {'format': 'violinoscope-report', 'version': 1, 'unit': 'R', 'layout': 'layout.json',
                    'inputs': [{'id': 'M', 'path': 'spans.json'}, {'id': 'P', 'path': 'spans.json'}],
                    'views': [{'id': 'pair', 'name': 'Pair', 'left': ['M'], 'right': ['P']},
                              {'id': 'main', 'name': 'Main', 'left': ['M']}]}
        (path / 'report.json').write_text(json.dumps(manifest))
        subprocess.run([sys.executable, str(ROOT / 'violinoscope.py'), '--report', str(path / 'report.json'),
                        '-o', str(path / 'report.html')], check=True, capture_output=True)
        async with async_playwright() as p:
            browser = await p.chromium.launch(args=ARGS)
            page = await browser.new_page()
            errors = []
            page.on('pageerror', lambda e: errors.append(str(e)))
            await page.goto((path / 'report.html').as_uri())
            await page.wait_for_function('window.TX && TX.layout.ready && TX.violins.G')
            result = await page.evaluate('''()=>{
              const p=TX.prepare('ms',true),zero=p.cols.findIndex(c=>c.id==='zero'),absent=p.cols.findIndex(c=>c.id==='absent');
              const before=JSON.stringify(TX.layout.state());TX.report.select('main');
              const q=TX.prepare('ms',true);
              return {zero:p.model.cols[zero].halves.left.median,missing:Number.isNaN(p.model.cols[absent].halves.left.median),
                same:before===JSON.stringify(TX.layout.state()),axis:[q.scale.lo,q.scale.hi],view:TX.layouts.current().view,
                legend:TX.report.groups().map(g=>g.id)};
            }''')
            assert result == {'zero': 0, 'missing': True, 'same': True, 'axis': [0, 25],
                              'view': preset['view'], 'legend': ['M', 'P']}, result
            assert not errors, errors
            await browser.close()
    print('Fixed axes, preset view export, dataset views and absent/zero medians passed')


asyncio.run(main())
