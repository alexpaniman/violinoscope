#!/usr/bin/env python3
"""Check a generated report and optionally compare attribution with another report.

Requires Playwright and the selected browser. Report HTML is read-only. Checks compare stable
dataset/trace/span IDs, never row positions or display names.
"""
import argparse
import asyncio
import hashlib
import json
from pathlib import Path
import sys
from playwright.async_api import async_playwright

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import layouts

ARGS = ['--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--ignore-gpu-blocklist']


async def inspect(browser, path, preset=None, screenshot=None):
    page = await browser.new_page(viewport={'width': 1800, 'height': 1100})
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    await page.goto(path.resolve().as_uri())
    await page.wait_for_function('window.TX && TX.layout.ready && TX.violins.G', timeout=180000)
    if not await page.evaluate("typeof TX.layout.availability === 'function'"):
        raise ValueError(f'{path} predates availability tracking. Refresh the viewer with tools/write_page.py '
                         'before checking observed and missing measurements.')
    state = await page.evaluate('TX.layout.state()')
    if preset:
        assert state == layouts.decode(json.loads(preset.read_text()))['layout'], 'Preset structure changed'
    # Every dataset view and presentation-only edit must retain the same ownership.
    snapshot = '''() => {
      const state=TX.layout.state(),nodes=[],visit=n=>{nodes.push(n.id);n.children.forEach(visit);};
      visit(state.main);state.projections.forEach(visit);nodes.sort();
      const times=nodes.map(id=>TX.layout.msOf(id)),available=nodes.map(id=>TX.layout.availability(id));
      // Older viewers reused u.s for derived measurements and copied the
      // original identities to summaryText. Current viewers keep units intact.
      const {units}=TX.summaryText ? JSON.parse(TX.summaryText) : window.EXPLORER_SUMMARY;
      return JSON.stringify({nodes,units:units.map((u,i)=>({id:JSON.stringify([u.ds,u.t,u.s||u.l]),
        values:nodes.map((id,k)=>[times[k][i],available[k][i]])}))});
    }'''
    before = await page.evaluate(snapshot)
    views = await page.evaluate('TX.meta.report?.views || []')
    for view in views:
        await page.evaluate('(id)=>TX.report.select(id)', view['id'])
        assert await page.evaluate('TX.layout.state()') == state, 'View changed the preset'
        assert await page.evaluate(snapshot) == before, 'View changed attribution'
    if views:
        await page.evaluate('(id)=>TX.report.select(id)', views[0]['id'])
    await page.evaluate('TX.layout.check()')
    exported = await page.evaluate('TX.layoutFiles.encode(TX.layouts.current())')
    assert layouts.decode(exported)['layout'] == state, 'Export changed identities or selectors'
    audit = await page.evaluate('TX.report.audit()')
    if screenshot:
        # A preset change can leave the axes in place while the dots for
        # the new view are still being prepared.
        await page.wait_for_function('TX.violins.G && TX.violins.G.pts.length === TX.violins.G.n '
                                     '&& !document.getElementById("v-dots").hidden', timeout=180000)
        await page.screenshot(path=str(screenshot))
    # A comparison report starts from its preset even after an earlier local edit.
    if views:
        await page.evaluate('TX.layout.clearChildren(TX.layout.rootKey())')
        await page.reload()
        await page.wait_for_function('window.TX && TX.layout.ready && TX.violins.G', timeout=180000)
        assert await page.evaluate('TX.layout.state()') == state, 'Stored working copy replaced the report preset'
    assert not errors, errors
    await page.close()
    return audit, json.loads(before)


async def run(args):
    async with async_playwright() as p:
        browser = await getattr(p, args.engine).launch(args=ARGS if args.engine == 'chromium' else [])
        audit, snapshot = await inspect(browser, args.report, args.preset, args.screenshot)
        compared = 0
        if args.compare:
            _, other = await inspect(browser, args.compare, args.preset)
            assert snapshot['nodes'] == other['nodes'], 'Different measurement identities'
            values = {u['id']: u['values'] for u in snapshot['units']}
            assert len(values) == len(snapshot['units']), 'Duplicate measurement identity'
            assert len({u['id'] for u in other['units']}) == len(other['units']), 'Duplicate comparison unit'
            for unit in other['units']:
                assert unit['id'] in values, 'Comparison unit absent from primary report'
                assert values[unit['id']] == unit['values'], 'Attribution depends on other recordings: ' + unit['id']
                compared += 1
        await browser.close()
    audit['checks'] = {'units': len(snapshot['units']), 'nodes': len(snapshot['nodes']), 'compared_units': compared,
                       'attribution_sha256': hashlib.sha256(json.dumps(snapshot, sort_keys=True).encode()).hexdigest()}
    if args.output:
        args.output.write_text(json.dumps(audit, indent=2) + '\n')
    print(json.dumps(audit['checks']))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('report', type=Path)
    parser.add_argument('--engine', choices=('chromium', 'firefox', 'webkit'), default='chromium')
    parser.add_argument('--preset', type=Path)
    parser.add_argument('--compare', type=Path)
    parser.add_argument('--output', type=Path)
    parser.add_argument('--screenshot', type=Path)
    asyncio.run(run(parser.parse_args()))
