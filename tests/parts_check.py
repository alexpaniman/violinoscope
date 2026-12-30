#!/usr/bin/env python3
"""Verify the automatic duration breakdown, its explanations, and exact what-if accounting."""
import argparse
import asyncio
import json
from pathlib import Path
from playwright.async_api import async_playwright
from browser_check import ARGS, opened


async def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('out')
    ap.add_argument('--shots')
    args = ap.parse_args()
    errors = []
    async with async_playwright() as p:
        browser = await p.chromium.launch(args=ARGS)
        page = await opened(browser, (Path(args.out).resolve() / 'index.html').as_uri(), errors)
        before = await page.evaluate('JSON.stringify(TX.layout.state())')
        # Pause a cold build. The filter remains usable, exports wait for
        # the complete chart, and an obsolete calculation cannot publish.
        assert await page.evaluate('''async()=>{
          const batch=TX.tasks.batch, schedule=TX.yieldTask, waiting=[];
          const roles={...TX.S.side}, chip=document.querySelector('#range-chip');
          const svg=document.querySelector('#range-svg'), save=document.querySelector('#range-picture');
          try {
            TX.tasks.batch=steps=>steps.next();
            TX.yieldTask=()=>new Promise(resolve=>waiting.push(resolve));
            chip.click();
            if (!TX.range.preparing || !save.disabled || !svg.querySelector('path') || !document.querySelector('#range-hi').value)
              return false;
            const colors=document.querySelector('#range-colors');
            if (colors.offsetWidth || !TX.range.preparing || waiting.length!==1) return false;
            for (const id of Object.keys(roles)) TX.S.side[id]='off';
            TX.render();
            if (TX.range.preparing || colors.offsetWidth || !svg.textContent.includes('Choose a dataset')) return false;
            waiting.shift()();
            await schedule();
            if (svg.querySelector('.band-label')) return false;
            Object.assign(TX.S.side,roles);
            TX.render();
            if (!TX.range.preparing || colors.checked) return false;
            chip.click();
            waiting.shift()();
            await schedule();
            return !TX.range.preparing && document.querySelector('#rangecard').hidden;
          } finally {
            TX.tasks.batch=batch; TX.yieldTask=schedule;
            Object.assign(TX.S.side,roles);
            TX.range.close();TX.range.invalidate();TX.render();
          }
        }''')
        await page.evaluate('''() => {
          const partition=TX.partitionSteps;
          TX.partitionSteps=function*(...args){
            const parts=yield* partition(...args);
            window.partsProbe={args,parts};
            return parts;
          };
          const breakdown=TX.rangeData.breakdownSteps;
          TX.rangeData.breakdownSteps=function*(rc,limit){
            yield* breakdown(rc,limit);
            partsProbe.drawn=rc.panels[0].dom.parts;
            partsProbe.plan=rc.order;
          };
        }''')
        await page.click('#range-chip')
        await page.locator('#range-svg .band-label').first.wait_for()
        assert await page.is_enabled('#range-picture')
        assert before == await page.evaluate('JSON.stringify(TX.layout.state())')
        labels = await page.locator('.band-label').all_text_contents()
        assert labels and not any(label.startswith('Rest of ') for label in labels)
        measured = await page.evaluate('''() => {
          const d=TX.layout.breakdown(), {parts,drawn,args:[mean]}=partsProbe;
          const ks=parts.flatMap(p=>Array.from(p.ks)),costNode=d.labels.indexOf('Run cost model'),cost=costNode>=0;
          const {parent,first,next}=d.branches;
          const under=k=>{
            const ids=[k];
            for(let c=first[k];c;c=next[c])ids.push(...under(c));
            return ids;
          };
          const costPeak = cost ? Math.max(...mean.values(under(costNode))) : 0;
          const underCost=k=>{for(;k>=0;k=parent[k])if(k===costNode)return true;return false;};
          // Display order follows phase colors, independently of the order
          // in which the allocation algorithm discovered the bands.
          const colors=[];
          for (const p of drawn) {
            if (colors.at(-1)!==p.hue) colors.push(p.hue);
            let k=p.node ?? -1;
            while (k>=d.ids.length) k=parent[k];
            if (p.hue!==(TX.layout.familyOf(d.ids[k]) ?? null)) throw Error('Wrong branch color');
          }
          const split=partsProbe.plan.grouped!==partsProbe.plan.relaxed;
          if (!split && new Set(colors).size!==colors.length) throw Error('Scattered phase colors');
          if (split===document.querySelector('#range-colors').parentElement.hidden) throw Error('Unexpected switch');
          for (const [j,total] of Array.from({length:mean.length},(_,j)=>[j,drawn.reduce((a,p)=>a+mean.values(p.ks)[j],0)]))
            if (Math.abs(total-1)>1e-8) throw Error('Lost time in displayed bands at '+j);
          window.costPart=drawn.findIndex(p=>!p.other&&underCost(p.node));
          return {nodes:d.labels.length,unique:new Set(ks).size,count:ks.length,
            maxError:Math.max(...d.rows.map(row=>Math.abs(Array.from(row.values()).reduce((a,b)=>a+b,0)-1))),
            costPeak,costShown:window.costPart>=0,
            bandError:Math.max(...Array.from({length:mean.length},(_,j)=>Math.abs(parts.reduce((a,p)=>a+mean.values(p.ks)[j],0)-1)))};
        }''')
        assert measured['nodes'] == measured['unique'] == measured['count']
        assert measured['maxError'] < 1e-8 and measured['bandError'] < 1e-8
        if measured['costPeak'] >= .10:
            assert measured['costShown'], 'Cost model remains hidden by its parent'
            cost=await page.evaluate('window.costPart')
            await page.locator(f'.band-label[data-k="{cost}"]').hover()
            assert await page.locator('#tip').is_visible()
            label=await page.evaluate('partsProbe.drawn[window.costPart].label')
            assert label in await page.locator('#tip').inner_text()
            if args.shots:
                Path(args.shots).mkdir(parents=True, exist_ok=True)
                await page.screenshot(path=f'{args.shots}/cost.png')
        other = page.locator('.band-label').last
        await other.hover()
        assert await page.locator('#tip').is_visible()
        tip = await page.locator('#tip').inner_text()
        assert f"of {await page.evaluate('TX.UNIT')}" in tip and ('span' in tip or 'compilation' in tip or 'No units' in tip), tip
        await other.click()
        assert await page.locator('#range-details').count() == 0
        assert await page.locator('.range-help').count() == 0
        box = await page.locator('#range-svg').bounding_box()
        await page.mouse.move(box['x'] + box['width'] - 2, box['y'] + 5)
        assert await page.locator('#range-svg').evaluate("e=>getComputedStyle(e).cursor") == 'default'
        assert await page.locator('#card-cross').is_hidden()
        # Display changes do not alter the automatic selection or measurements.
        await page.evaluate('''() => {const c=TX.data.columns.find(c=>!c.second&&TX.layout.open(c.id));if(c)TX.layout.collapse(c.id);}''')
        await page.wait_for_function('!TX.range.preparing')
        assert labels == await page.locator('.band-label').all_text_contents()
        # Fresh reports start at the root; configure a phase for factor checks.
        await page.evaluate('''()=>{const L=TX.layout;if(!TX.data.columns.some(c=>!c.second&&!c.async))L.add([L.candidates(L.rootKey())[0].id],L.rootKey());}''')
        # Projected fine-grained shares must sum to the same latency as the existing what-if model.
        for factor in (0, .5, 1.7):
            error = await page.evaluate('''factor => {
              const c=TX.data.columns.find(c=>!c.second&&!c.async);TX.setFactor(c.id,factor);
              const d=TX.layout.breakdown();return Math.max(...d.rows.map((row,i)=>
                Math.abs(Array.from(row.values()).reduce((a,b)=>a+b,0)*TX.data.units[i].ms-TX.totalMs(i,false))));
            }''', factor)
            assert error < .002, error
        # A copied projection intersects the main-tree factor, rather than applying evenly to the parent.
        error = await page.evaluate('''() => {
          const L=TX.layout, c=TX.data.columns.find(c=>!c.second&&!c.async);
          const child=L.kids(c.id).find(id=>!L.async(id))||c.id, copy=L.copyOver(child);
          TX.setFactor(c.id,.5);TX.setFactor(copy,.5);
          const d=L.breakdown();return Math.max(...d.rows.map((row,i)=>
            Math.abs(Array.from(row.values()).reduce((a,b)=>a+b,0)*TX.data.units[i].ms-TX.totalMs(i,false))));
        }''')
        assert error < .002, error
        await browser.close()
    assert not errors, errors
    print(json.dumps({'checks':'automatic parts, conservation, cost model, hover, clean labels, closed branches, what-if',
                      'labels':labels,'nodes':measured['nodes'],'javascript_errors':errors}, indent=2))


asyncio.run(main())
