#!/usr/bin/env python3
"""Verify exact phase results and retained memory across repeated Setup filter changes."""
import argparse
import asyncio
import json
from pathlib import Path
import time

from playwright.async_api import async_playwright

from browser_check import READY
from workload_bench import memory


# Keep both references in the page to avoid transferring millions of values
# after each edit. Copy the columns so later mutations cannot hide a mismatch.
CHECKPOINT = """active => {
  const state=TX.layout.state(), ids=[];
  function visit(n) { ids.push(n.id); n.children.forEach(visit); }
  visit(state.main);
  state.projections.forEach(visit);
  const paths=TX.layout.pathCount, layout=JSON.stringify(state);
  const snapshots=window.checkpoints ||= {};
  const prior=snapshots[active];
  if (prior && (prior.layout!==layout || prior.paths!==paths))
    throw Error('Layout or path count changed');
  const columns=[];
  for (const [k,id] of ids.entries()) {
    const ms=TX.layout.msOf(id), mask=TX.layout.availability(id);
    if (!prior) columns.push({ms:Float64Array.from(ms),mask:Uint8Array.from(mask)});
    else for (let i=0;i<TX.NU;i++) {
      if (!Object.is(ms[i],prior.columns[k].ms[i]) || +mask[i]!==prior.columns[k].mask[i])
        throw Error('Measurement changed for unit '+i+' and phase '+id);
    }
  }
  if (!prior) snapshots[active]={layout,paths,columns};
  return {nodes:ids.length,units:TX.NU,checked:!!prior,paths};
}"""


async def exercise(page, cycles):
    session = await page.context.new_cdp_session(page)
    await page.click('#open-setup')
    await page.wait_for_function("TX.S.view==='setup' && !TX.setup.preparing")
    checkbox = page.locator('#setup-limits input:enabled').first
    assert await checkbox.count() and not await checkbox.is_checked(), (
        'Use a comparison report with two active sides and no matching filters')
    target = await checkbox.get_attribute('data-id')
    rows = []
    for step in range(2 * cycles + 1):
        active = bool(step % 2)
        elapsed = None
        if step:
            if not await page.eval_on_selector('#setup-limits', 'el=>el.open'):
                await page.click('#setup-limits summary')
            assert await checkbox.get_attribute('data-id') == target
            assert await checkbox.is_checked() != active
            await checkbox.click()
            await page.wait_for_function('TX.setup.dirty && !TX.setup.preparing')
            start = time.perf_counter()
            await page.click('#setup-apply')
            await page.wait_for_function('!TX.setup.dirty && !TX.setup.busy && !TX.setup.preparing')
            elapsed = round((time.perf_counter() - start) * 1000, 1)
            assert await page.evaluate('d=>!!TX.alignment.spec[d]?.only', target) == active
        row = await page.evaluate(CHECKPOINT, active)
        assert row['checked'] == (step >= 2)
        await page.wait_for_timeout(300)
        row.update(step=step, active=active, elapsedMs=elapsed, **await memory(session))
        row['domNodes'] = (await session.send('Memory.getDOMCounters'))['nodes']
        rows.append(row)
        print(f"Step {step}, {row['paths']:,} paths, {row['usedSize']} MiB heap, "
              f"{row['backingStorageSize']} MiB backing storage, {row['domNodes']:,} DOM nodes", flush=True)
    return dict(cycles=cycles, target=target, checkpoints=rows)


async def run(args):
    async with async_playwright() as pw:
        browser = await pw.chromium.launch()
        try:
            page = await browser.new_page(offline=True, viewport=dict(width=1500, height=900))
            errors = []
            page.on('pageerror', lambda error: errors.append(str(error)))
            page.on('console', lambda msg: errors.append(msg.text) if msg.type == 'error' else None)
            await page.goto(args.report.resolve().as_uri(), timeout=180000)
            await page.wait_for_function(READY, timeout=180000)
            results = await exercise(page, args.cycles)
            assert not errors, errors
            if args.output:
                args.output.write_text(json.dumps(dict(browser=browser.version, **results), indent=2) + '\n')
        finally:
            await browser.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('report', type=Path)
    parser.add_argument('--cycles', type=int, default=2)
    parser.add_argument('--output', type=Path)
    args = parser.parse_args()
    if args.cycles < 1:
        parser.error('--cycles must be positive')
    asyncio.run(run(args))
