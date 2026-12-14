#!/usr/bin/env python3
"""Check both sides of two joins against the color transitions in the row above."""
import asyncio
import json
from pathlib import Path
import random
import subprocess
import sys
import tempfile

from playwright.async_api import async_playwright
from browser_check import ARGS, READY
from synth import Trace

ROOT = Path(__file__).resolve().parents[1]


def fixture(folder):
    trace = Trace(random.Random(1), 0)
    base = 1_700_000_000_000_000_000
    def add(name, parent, start, end):
        return trace.span(name, parent, base+int(start*1e6), base+int(end*1e6))
    root = add('Request', '', 0, 100)
    parse = add('Parse', root, 0, 50)
    add('Tick', parse, 12, 12.1)
    optimize = add('Optimize', root, 50, 80)
    add('Isolated', optimize, 55, 75)
    add('Emit', root, 80, 100)
    data = folder/'three.jsonl'
    data.write_text(''.join(json.dumps(s)+'\n' for s in trace.spans))
    subprocess.run([sys.executable, str(ROOT/'violinoscope.py'), str(data), '--unit', 'Request',
                    '-o', str(folder/'out')], check=True, capture_output=True)
    return (folder/'out/index.html').as_uri()


# The same three phases have the same order in the timeline and the packed graph.
SAMPLE = """async ([profile,width])=>{
  const el=document.querySelector('#flame');
  el.style.width=(width+36)+'px';
  TX.go(...(profile?['profile','flame']:['timeline','chart']));
  if (!profile) TX.nav.set(0,100);
  await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
  const ctx=document.querySelector('#flame-canvas').getContext('2d'), t=ctx.getTransform();
  const y=TX.contentTop()+26+(profile?8:6)+12;
  const x=f=>Math.ceil((16+width*f)*t.a+t.e-.5);
  const read=(px,d)=>[...ctx.getImageData(px,Math.floor(t.d*(y+15*d)+t.f),1,1).data];
  const line=(px,d)=>[-2,-1,0,1].map(offset=>read(px+offset,d));
  return {bg:TX.T.bg, joins:[.5,.8].map(f=>[line(x(f),0),line(x(f),1)]),
    isolated:line(x(.75),2),tick:read(x(.12),2)};
}"""


async def main():
    with tempfile.TemporaryDirectory() as tmp:
        url = fixture(Path(tmp))
        async with async_playwright() as pw:
            browser = await pw.chromium.launch(args=ARGS)
            for scale in (1, 1.5, 2):
                page = await browser.new_page(viewport={'width': 1236, 'height': 750},
                                              color_scheme='dark', device_scale_factor=scale)
                await page.goto(url)
                await page.wait_for_function(READY)
                await page.evaluate("""()=>{ TX.layout.fresh();
                  TX.layout.add(['~pick:Parse','~pick:Optimize','~pick:Emit'],'Request');
                  TX.S.slabColors.profile=TX.S.slabColors.timeline='through'; }""")
                for profile, width in [(False, 1200), (True, 1200), (False, 20), (False, 1187), (True, 1187), (False, 23)]:
                    result = await page.evaluate(SAMPLE, [profile, width])
                    bg = bytes.fromhex(result['bg'][1:])
                    for parent, child in result['joins']:
                        case = (scale, profile, width, parent, child)
                        assert parent[0] == parent[1] != parent[2] == parent[3], case
                        assert child[0] == parent[0] and child[3] == parent[3], case
                        # A one-CSS-pixel line covers half its width on each side.
                        for i in (1, 2):
                            expected = [v+(b-v)*scale/2 for v,b in zip(parent[i],bg)]
                            assert max(abs(a-b) for a,b in zip(child[i],expected)) <= 2, case
                    if not profile and width == 1200:
                        assert [p[3] for p in result['isolated']] == [255, 255, 0, 0]
                        assert result['tick'][3] > 0
                await page.close()
            await browser.close()
    print('Centered separators, fractional positions, compact rows, real gaps and narrow ticks passed')


if __name__ == '__main__':
    asyncio.run(main())
