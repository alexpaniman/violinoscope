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
from check_report import ARGS, inspect


async def main():
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp)
        root = {'name': 'R', 'traceId': '1' * 32, 'spanId': '2' * 16,
                'startTimeUnixNano': '1000000000', 'endTimeUnixNano': '1010000000'}
        zero = {**root, 'name': 'Zero', 'spanId': '3' * 16, 'parentSpanId': root['spanId'],
                'endTimeUnixNano': root['startTimeUnixNano']}
        (path / 'spans.json').write_text(json.dumps({'resourceSpans': [{'scopeSpans': [{'spans': [root, zero]}]}]}))
        short=[dict(root,traceId=str(i+4)*32,endTimeUnixNano=str(1_000_000_000+ns))
               for i,ns in enumerate([0,100,200,10_000])]
        (path / 'short.json').write_text(json.dumps({'resourceSpans': [{'scopeSpans': [{'spans': short}]}]}))
        preset = {'format': 'violinoscope-layout', 'version': 5, 'unit': 'R', 'name': 'Human',
                  'tree': {'id': 'R', 'span': 'R', 'open': True, 'children': [
                      {'id': 'zero', 'span': 'Zero'}, {'id': 'absent', 'span': 'Absent'}]},
                  'view': {'mode': 'ms', 'linear': True, 'axisMs': [0, 25], 'range': [0, 50]}}
        (path / 'layout.json').write_text(json.dumps(preset))
        manifest = {'format': 'violinoscope-report', 'version': 1, 'unit': 'R', 'layout': 'layout.json',
                    'inputs': [{'id': 'M', 'path': 'spans.json', 'name': 'Suite · Reference'},
                               {'id': 'P', 'path': 'short.json', 'name': 'Suite · Candidate'}],
                    'views': [{'id': 'pair', 'name': 'Suite · Pair', 'left': ['M'], 'right': ['P']},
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
            assert await page.evaluate("['M','P'].map(TX.report.shortName)") == ['Reference', 'Candidate']
            assert await page.evaluate("TX.groupName('M')") == 'Suite · Reference'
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
            assert await page.evaluate("TX.report.shortName('M')") == 'Suite · Reference'
            axes=await page.evaluate("""()=>{
              const results=[];
              for (const [linear,axisMs] of [[false,[0,.005]],[false,[.002,.004]],
                  [true,[.002,.004]],[false,[3,7]],[false,null]]) {
                Object.assign(TX.S,{axisMs,linear});
                TX.render({force:true});
                const {p,pts}=TX.violins.G, {lo,hi,ticks,above,below}=p.scale;
                const valid=hi>lo && ticks.length>1 && ticks.every(t=>Number.isFinite(t.v)) &&
                  pts.every(a=>a.y.every(Number.isFinite)) &&
                  !/NaN|Infinity/.test(document.querySelector('#v-over').innerHTML);
                results.push({valid,above,below});
              }
              return results;
            }""")
            assert all(a['valid'] for a in axes),axes
            assert [(a['above'],a['below']) for a in axes]==[(1,0),(1,1),(1,1),(1,1),(0,0)],axes
            # Changing just the upper bound must preserve zeros. Two
            # different sub-microsecond calls must remain distinguishable.
            await page.evaluate("()=>{TX.report.select('pair');TX.setRange(null);}")
            await page.click('#range-chip')
            assert await page.input_value('#range-lo')=='0'
            await page.fill('#range-hi','0.00015')
            await page.press('#range-hi','Enter')
            visible='TX.allInView().map(i=>TX.data.units[i].ms).sort((a,b)=>a-b)'
            assert await page.evaluate(visible)==[0,.0001]
            assert await page.evaluate("""()=>{
              const svg=document.querySelector('#range-svg');
              return !/NaN|Infinity/.test(svg.innerHTML) &&
                [...svg.querySelectorAll('text')].some(el=>el.textContent==='0');
            }""")
            await page.fill('#range-lo','0.00005')
            await page.press('#range-lo','Enter')
            assert await page.evaluate(visible)==[.0001]
            await page.click('#range-all')
            assert await page.evaluate(visible)==[0,.0001,.0002,.01,10]
            # The left stop represents a measured zero, even on a log axis.
            svg=await page.locator('#range-svg').bounding_box()
            await page.mouse.move(svg['x']+7.5,svg['y']+60)
            assert 'At 0 ms' in await page.locator('#tip').inner_text()
            # An exact duration collapses both handles. Either edge must
            # remain draggable, including the zero-only filter.
            for ms,delta,other in [(0,90,.0001),(.0001,90,.0002),(.0001,-90,0)]:
                await page.evaluate('ms=>TX.setRange([ms,ms])', ms)
                assert await page.evaluate(visible)==[ms]
                handles=page.locator('#range-svg rect[height="18"]')
                box=await handles.nth(1 if delta>0 else 0).bounding_box()
                x,y=box['x']+box['width']/2,box['y']+box['height']/2
                await page.mouse.move(x+(1 if delta>0 else -1),y)
                await page.mouse.down()
                await page.mouse.move(x+delta,y,steps=4)
                await page.mouse.up()
                shown=await page.evaluate(visible)
                assert ms in shown and other in shown, (ms,delta,shown)
            assert not errors, errors
            screenshot=path/'report.png'
            _, snapshot=await inspect(browser, path/'report.html', screenshot=screenshot)
            assert screenshot.read_bytes().startswith(b'\x89PNG')
            assert len(snapshot['units'])==5
            assert sorted(snapshot['nodes'])==['R','absent','zero']
            assert len({unit['id'] for unit in snapshot['units']})==5
            await browser.close()
    print('Fixed axes, preset view export, dataset views and absent/zero medians passed')


asyncio.run(main())
