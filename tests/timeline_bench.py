"""Measure cold and warm Timeline opening and a sibling reorder on matched report presets."""
import argparse
import asyncio
import json
from pathlib import Path
from statistics import median
from playwright.async_api import async_playwright
from browser_check import ARGS


async def sample(browser, report, preset):
    page = await browser.new_page(viewport={'width':1500,'height':900}, offline=True)
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    try:
        await page.goto(report.resolve().as_uri())
        await page.wait_for_function('window.TX?.violins?.G && TX.layout.ready', timeout=180000)
        await page.evaluate("""async preset=>{
          const X=TX,T=X.layout,frame=()=>new Promise(requestAnimationFrame);
          const settled=async()=>{await frame();await frame();};
          if (preset !== null) X.report.select(preset);
          await settled();
          const root=T.rootKey(),children=T.configuredChildren(root).filter(id=>T.shown(id));
          if (children.length<2) throw Error('This benchmark requires two visible sibling phases under the unit');
          window.bench={
            phases:async()=>{X.go('violins');await settled();},
            rename:async()=>{T.rename(children[0],T.label(children[0])+' trial');await settled();},
            open:async()=>{const a=performance.now();X.go('timeline','chart');await settled();return performance.now()-a;},
            reorder:()=>{const a=performance.now();T.transfer(children.at(-1),root,children[0]);return performance.now()-a;}
          };
        }""",preset)
        cdp=await page.context.new_cdp_session(page)
        await cdp.send('Performance.enable')
        async def task_time():
            metrics=(await cdp.send('Performance.getMetrics'))['metrics']
            return 1000*next(m['value'] for m in metrics if m['name']=='TaskDuration')
        result={}
        for action in ('cold','warm','renamed'):
            if action!='cold':
                await page.evaluate('bench.phases()')
            if action=='renamed':
                await page.evaluate('bench.rename()')
            cpu=await task_time()
            result[action]=await page.evaluate('bench.open()')
            result[action+'_cpu']=await task_time()-cpu
        await page.evaluate('bench.phases()')
        result['reorder']=await page.evaluate('bench.reorder()')
        if errors:
            raise RuntimeError(errors)
        return result
    finally:
        await page.close()


async def run(args):
    samples = []
    async with async_playwright() as pw:
        browser = await pw.chromium.launch(args=ARGS)
        for iteration in range(args.repeat):
            start = iteration % len(args.reports)
            for preset in args.presets:
                for report in args.reports[start:] + args.reports[:start]:
                    values = await sample(browser,report,preset)
                    samples.append({'report':str(report),'preset':preset,'iteration':iteration,**values})
                    print(report,preset,iteration,values,flush=True)
        await browser.close()
    medians = {}
    for report in args.reports:
        medians[str(report)] = {}
        for preset in args.presets:
            rows = [r for r in samples if r['report']==str(report) and r['preset']==preset]
            medians[str(report)][preset if preset is not None else 'initial'] = {
                key:round(median(r[key] for r in rows),1)
                for key in ('cold','warm','renamed','cold_cpu','warm_cpu','renamed_cpu','reorder')}
    args.output.write_text(json.dumps({'medians_ms':medians,'samples_ms':samples},indent=2)+'\n')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('reports',type=Path,nargs='+')
    parser.add_argument('--presets',nargs='+',default=[None],help='Dataset preset IDs. Defaults to the initial view.')
    parser.add_argument('--repeat',type=int,default=3)
    parser.add_argument('--output',type=Path,required=True)
    asyncio.run(run(parser.parse_args()))
