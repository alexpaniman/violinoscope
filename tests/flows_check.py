#!/usr/bin/env python3
"""Exercise dependency groups and flow inheritance through conversion and the browser views."""
import asyncio
import json
import random
import subprocess
import sys
import tempfile
from pathlib import Path

from playwright.async_api import async_playwright
from browser_check import ARGS, opened
from synth import Trace

ROOT = Path(__file__).resolve().parents[1]


def fixture(folder):
    file = folder / 'flows.jsonl'
    with file.open('w') as out:
        for i in range(12):
            t = Trace(random.Random(i), i)
            base = 1_700_000_000_000_000_000 + i * 150_000_000

            def span(name, parent, start, end, flow=False):
                return t.span(name, parent, base + start * 1_000_000, base + end * 1_000_000,
                              {'span.flow': 'async'} if flow else None)

            root = span('Compile query', '', 0, 100, True)
            phase = span('Annotate IO', root, 0, 60)
            join = span('Await table metadata', phase, 10, 80, True)
            request = span('Resolve', join, 10, 55, True)
            span('Decode', request, 20, 30)
            late = span('Load', join, 30, 130, True)
            span('Await without dependency links', root, 5, 90, True)
            span('Mixed flow', root, 85, 90)
            span('Mixed flow', root, 85, 95, True)
            source = next(s for s in t.spans if s['spanId'] == join)
            source['links'] = [{'traceId': t.trace_id, 'spanId': target,
                                'attributes': [{'key': 'span.link.relation', 'value': {'stringValue': 'depends_on'}}]}
                               for target in (request, late)]
            for s in t.spans:
                out.write(json.dumps(s) + '\n')
    subprocess.run([sys.executable, str(ROOT / 'violinoscope.py'), str(file), '--unit', 'Compile query', '--left', 'flows',
                    '-o', str(folder / 'out')], check=True, capture_output=True)
    return (folder / 'out' / 'index.html').as_uri()


def tail_fixture(folder):
    """A tail covers an apparent 25-second gap and outlasts eleven later roots; another run follows."""
    inputs = []
    for run, count in [('a', 12), ('b', 1)]:
        file = folder / f'{run}.jsonl'
        with file.open('w') as out:
            for i in range(count):
                t = Trace(random.Random(i + (100 if run == 'b' else 0)), i)
                at = 0 if i == 0 else 25000 + (i - 1) * 150
                base = 1_700_000_000_000_000_000 + at * 1_000_000
                root = t.span('Compile query', '', base, base + 100_000_000)
                if i == 0:
                    end = 31500 if run == 'a' else 5000
                    t.span('Long cleanup', root, base + 20_000_000, base + end * 1_000_000, {'span.flow': 'async'})
                for s in t.spans:
                    out.write(json.dumps(s) + '\n')
        inputs.append(f'{run}={file}')
    subprocess.run([sys.executable, str(ROOT / 'violinoscope.py'), *inputs, '--unit', 'Compile query',
                    '--left', 'a,b', '--split-data', '-o', str(folder / 'out')], check=True, capture_output=True)
    return (folder / 'out' / 'index.html').as_uri()


async def delayed_tail(browser, folder, errors):
    """Load a second chunk after navigation has opened, checking both All and an existing zoom."""
    url = tail_fixture(folder)
    data = folder / 'out' / 'data'
    summary = json.loads((data / 'summary.js').read_text().split('=', 1)[1].rstrip().rstrip(';'))
    chunk = json.loads((data / 'trees-0000.js').read_text().split(']=', 1)[1].rstrip().rstrip(';'))
    # Keep the 200-unit limit. This part ends early, as it would when
    # packaging a large tree. Offsets must follow each unit's part number.
    for i, unit in enumerate(summary['units']):
        unit['k'] = i // 12
    (data / 'summary.js').write_text('window.EXPLORER_SUMMARY=' + json.dumps(summary) + ';')
    for k in range(2):
        part = {**chunk, 'chunk': k, 'trees': chunk['trees'][k*12:(k+1)*12]}
        (data / f'trees-{k:04d}.js').write_text(
            f'(window.EXPLORER_CHUNKS=window.EXPLORER_CHUNKS||{{}})[{k}]=' + json.dumps(part) + ';')
    for zoomed in (False, True):
        page = await browser.new_page(viewport={'width': 1440, 'height': 820})
        page.on('pageerror', lambda e: errors.append(str(e)))
        await page.add_init_script('''
          const append=Node.prototype.appendChild;
          Node.prototype.appendChild=function(node){
            if(node.tagName==='SCRIPT'&&node.src.endsWith('trees-0001.js')){
              window.releaseTail=()=>append.call(this,node);return node;
            }
            return append.call(this,node);
          };
        ''')
        await page.goto(url)
        await page.wait_for_function('window.releaseTail && TX.chunksLoaded()===1')
        # A summary across every unit needs the complete index. A unit that
        # has already arrived can be inspected without waiting for the tail.
        await page.evaluate("TX.go('spans')")
        assert '1 of 2 parts' in await page.locator('#view-loading').inner_text()
        await page.evaluate("TX.go('profile','flame')")
        assert await page.evaluate('TX.viewLoader.busy')
        await page.evaluate('TX.select(0)')
        await page.wait_for_function('!TX.viewLoader.busy')
        assert await page.evaluate('TX.flame.profileModel().units') == 1
        await page.evaluate('TX.select(null)')
        assert await page.evaluate('TX.viewLoader.busy')
        await page.evaluate("TX.go('timeline','chart')")
        assert not await page.evaluate('TX.viewLoader.busy')
        await page.click('#timeline-order summary')
        await page.click('[data-timeline=wall]')
        assert await page.evaluate('TX.nav.model().dMax') == 33100
        if zoomed:
            await page.evaluate('TX.nav.set(33020,33080)')
        else:
            await page.evaluate("TX.go('profile')")
        await page.evaluate('releaseTail()')
        await page.wait_for_function('TX.layout.ready && TX.chunksLoaded()===TX.chunkCount && !TX.viewLoader.busy')
        if not zoomed:
            assert await page.evaluate('TX.flame.profileModel().units') == 13
            await page.evaluate("TX.go('timeline','chart')")
        assert await page.evaluate('[TX.chunkCount, TX.chunkStart(1), TX.chunkStart(2)]') == [2, 12, 13]
        assert await page.evaluate('TX.recordedSpans(12).flat.length') == 10
        assert await page.evaluate('TX.nav.model().dMax') == 38000
        window = await page.evaluate('TX.nav.win()')
        if zoomed:
            assert window == [33020,33080], window
        else:
            assert window[0] <= 0 and window[1] >= 38000, window
        await page.close()

    # A missing transfer and a script with no registered data both permit a later retry.
    broken = await browser.new_page()
    await broken.add_init_script("""window.reads=[0,0];const append=Node.prototype.appendChild;
      Node.prototype.appendChild=function(n){
        const m=n.tagName==='SCRIPT' && n.src.match(/trees-000([01])[.]js$/);
        if(m && ++reads[+m[1]]===1){queueMicrotask(()=>+m[1]===0?n.onerror():n.onload());return n;}
        return append.call(this,n);
      };""")
    await broken.goto(url)
    await broken.wait_for_selector('#load-error:not([hidden])')
    assert 'trace part' in await broken.locator('#load-error').inner_text()
    await broken.locator('#load-error button').click()
    await broken.wait_for_function('TX.layout.ready && TX.chunksLoaded()===2', timeout=10000)
    assert await broken.locator('#load-error').is_hidden()
    assert await broken.evaluate('reads') == [2,2]
    await broken.close()


async def overlapping_children(browser, folder, errors):
    t = Trace(random.Random(1), 0)
    root = t.span('Root', '', 0, 100000000)
    work = t.span('Work', root, 10000000, 90000000)
    for name, a, b in [('First',10,40), ('Second',30,50), ('Late',70,105), ('Point',25,25)]:
        t.span(name, work, a*1000000, b*1000000)
    t.span('Independent', work, 50000000, 70000000, {'span.flow':'async'})
    path = folder/'overlap.json'
    path.write_text(json.dumps(t.spans))
    target = folder/'overlap.html'
    subprocess.run([sys.executable,str(ROOT/'violinoscope.py'),str(path),'-o',str(target)],check=True,capture_output=True)
    page = await opened(browser,target.as_uri(),errors)
    await page.click('[data-tab=spans]')
    await page.evaluate('TX.select(0,{keepWindow:true})')
    for tree in ['false','true']:
        await page.click(f'[data-tree={tree}]')
        if tree=='true':
            await page.click('#spans [data-level=all]')
        row = page.locator('#spans tr[data-name=Work]')
        assert await row.locator('.time .v').all_text_contents() == ['20 ms','80 ms','20 ms','80 ms']
        assert await page.locator('#spans tr[data-name=Point] .mine .v').all_text_contents() == ['0 µs','0 µs']
    await page.click('[data-tab=profile]')
    for selection in [None,0]:
        await page.evaluate('i=>TX.select(i,{keepWindow:true})',selection)
        assert await page.evaluate("""()=>{const h=TX.flame.profileModel();
          const k=h.sync.rects.find(r=>r.node.name==='Work').k;return [h.self(k),h.inner(k)]}""") == [20,60]
    await page.evaluate("TX.spans.pick('Work');TX.go('profile','callees')")
    assert await page.evaluate('TX.flame.profileModel().self(TX.flame.profileModel().sync.rects[0].k)')==20
    await page.evaluate("TX.go('timeline','waterfall')")
    await page.locator('#timeline [data-level=all]').click()
    await page.locator('.tl-row[data-row="1"]').hover()
    assert 'self 20 ms' in await page.locator('#tip').inner_text()
    await page.close()


async def main():
    errors = []
    with tempfile.TemporaryDirectory(prefix='violinoscope-flows-') as tmp:
        url = fixture(Path(tmp))
        async with async_playwright() as p:
            browser = await p.chromium.launch(args=ARGS)
            page = await opened(browser, url, errors)
            assert await page.evaluate("""()=>TX.data.units.every((_,i)=>{
              const {tree,flat,names,flow}=TX.rawSpans(i), lanes=[];
              for (const r of flow.asyncRows) {
                const k=flow.root[r]*5, t=TX.trackIndex.get(names[flat[k]]), lane=flat[k+4]>>>10;
                const depth=lanes[t] ||= [];
                depth[lane]=Math.max(depth[lane] || 0,flow.depth[r]+1);
              }
              return tree.timeline && TX.mainDepthOf(i)===flow.mainDepth &&
                TX.spanExtent(i).every((v,k)=>Math.abs(v-flow.extent[k])<1e-9) &&
                TX.TRACKS.every((_,t)=>JSON.stringify(lanes[t]||[])===JSON.stringify(TX.trackDepthsOf(i)[t]||[]));
            })""")
            actual = await page.evaluate('''() => {
              const T=TX.layout,root=T.rootKey(),pick=n=>'~pick:'+encodeURIComponent(n),phase=T.add([pick('Annotate IO')],root)[0],join=T.add([pick('Await table metadata')],phase)[0],copy=T.copyOver(join);window.flowTest={phase,join};
              const {flat,names,flow}=TX.rawSpans(0);
              const request=flow.asyncRows.find(r=>names[flat[5*r]]==='Resolve');
              const child=flow.asyncRows.find(r=>names[flat[5*r]]==='Decode');
              return {join:T.msOf(join)[0],copy:T.msOf(copy)[0],phase:T.msOf(phase)[0],
                sameFlow:flow.root[request]===request&&flow.root[child]===request,
                childDepth:flow.depth[child],childStartsFlow:!!flow.start[child],
                bad:T.candidates(TX.ROOT2,'Await without').length===1,
                main:TX.data.columns.filter(c=>!c.second).map(c=>c.label)};
            }''')
            assert actual['join'] == 50 and actual['copy'] == 70 and actual['phase'] == 60, actual
            assert actual['sameFlow'] and actual['childDepth'] == 1 and not actual['childStartsFlow'], actual
            assert actual['bad'] and 'Await table metadata' in actual['main'] and 'Resolve' not in actual['main'], actual
            # Concatenation packs tails too, and changes no unit time or flow semantics.
            await page.evaluate("TX.nav.arrange('unit')")
            assert await page.evaluate('TX.nav.model().dMax') == 12 * 130
            assert await page.evaluate('''()=>{const m=TX.nav.model();return m.units.every((i,k)=>!k||m.start[i]>=m.start[m.units[k-1]]+TX.spanExtent(m.units[k-1])[1]);}''')
            assert await page.evaluate('TX.totalMs(0)') == 100
            await page.evaluate("TX.nav.arrange('wall')")
            for shown in (True, False, True):
                projection = await page.evaluate('''shown => {
                  const {phase,join}=flowTest,T=TX.layout;if(shown)T.add([join]);else T.hide(join);
                  TX.setFactor(phase,.5);
                  return {total:TX.totalMs(0),fine:Array.from(T.breakdown().rows[0].values()).reduce((s,v)=>s+v,0)*100};
                }''', shown)
                assert abs(projection['total'] - 70) < 1e-8 and abs(projection['fine'] - 70) < 1e-8, projection
            await page.evaluate('TX.layout.clearFactors();TX.go("profile","table")')
            assert await page.evaluate('TX.totalMs(0)') == 100
            for name in ('Resolve', 'Decode'):
                assert await page.locator(f'.spans-table tr[data-name="{name}"] i.async').count() == 1
            mixed = page.locator('.spans-table tr[data-name="Mixed flow"] i.async.mixed')
            assert await mixed.get_attribute('title') == '12 of 24 occurrences in separate logical flows'
            await page.click('[data-tree=true]')
            await page.click('.spans-table [data-level=all]')
            child = page.locator('.spans-table tr[data-name="Decode"]')
            request = page.locator('.spans-table tr[data-name="Resolve"]')
            assert await child.count() == 1, (await page.locator('.spans-table tbody').inner_text(),
                await page.evaluate('({side:TX.S.side,range:TX.S.range,units:TX.allInView(),groups:TX.data.groups})'),errors)
            # Closing Resolve hides its child while preserving the track root.
            await request.locator('.twist').click()
            assert await child.count() == 0 and await request.count() == 1
            await request.locator('.twist').click()
            assert await child.count() == 1
            assert await child.locator('i.async').count() == 1
            # Same-flow child time is deducted from its request's self time, both in aggregate and selection.
            assert await request.locator('td.time').first.get_attribute('title') == '35% of Compile query time'
            await page.evaluate('''() => {
              window.flowLabels=[];const f=CanvasRenderingContext2D.prototype.fillText;
              CanvasRenderingContext2D.prototype.fillText=function(text,x,y,...rest){
                if(text==='Decode'||text==='Resolve')flowLabels.push({text,x,y,canvas:this.canvas.id});
                return f.call(this,text,x,y,...rest);
              };
            }''')
            for view in ('profile', 'timeline'):
                await page.evaluate('''view => {
                  flowLabels=[];TX.S.sel=0;TX.go(view,view==='profile'?'flame':'chart');
                  TX.flame.selectionChanged();if(view==='timeline')TX.flame.zoomToSpan(0,0);
                }''', view)
                await page.wait_for_timeout(600)
                labels = await page.evaluate('flowLabels')
                assert any(c['text'] == 'Decode' for c in labels), (view, labels)
                assert any(c['text'] == 'Decode' and r['text'] == 'Resolve' and c['canvas'] == r['canvas']
                           and c['y'] > r['y'] for c in labels for r in labels), (view, labels)
            await page.evaluate('TX.go("timeline","waterfall")')
            await page.wait_for_timeout(100)
            for name in ('Resolve', 'Decode'):
                row = page.locator('.tl-row').filter(has=page.locator('.nm', has_text=name)).first
                assert await row.locator('.tl-bar.async').count() == 1
                await row.hover()
                expected = 'Starts a separate logical flow' if name == 'Resolve' else 'Within a separate logical flow'
                assert expected in await page.locator('#tip').inner_text()
                await row.locator('.nm').click()
                assert await page.evaluate('TX.S.name') == name
            # Focused graphs use the normal profile renderer and keep flow boundaries.
            await page.evaluate("TX.select(null);TX.spans.pick('Await table metadata');TX.go('profile','callees')")
            actual = await page.evaluate("""() => {
              const h=TX.flame.profileModel(),bars=t=>t.rects.map(r=>({name:r.node.name,dur:h.dur(r.k),width:r.x1-r.x0,async:r.node.async}));
              return {total:h.total,main:bars(h.sync),flows:h.tracks.map(bars),origins:h.origins};
            }""")
            assert actual['total']==840 and len(actual['main'])==1,actual
            flows={bars[0]['name']:bars for bars in actual['flows']}
            assert flows['Resolve'][0]['dur']==540 and flows['Load'][0]['dur']==1200,flows
            decode=next(b for b in flows['Resolve'] if b['name']=='Decode')
            assert abs(decode['width']/flows['Resolve'][0]['width']-10/45)<1e-8 and decode['async'],decode
            assert actual['origins']==['Annotate IO'],actual
            assert await page.locator('#flame').is_visible() and await page.locator('#overview').is_visible()
            await page.evaluate("TX.spans.pick('Decode');TX.go('profile','callers')")
            actual=await page.evaluate("""()=>{const h=TX.flame.profileModel();return {names:h.sync.rects.map(r=>r.node.name),origins:h.origins,total:h.total};}""")
            assert actual['names']==['Decode','Resolve'] and actual['total']==120,actual
            assert actual['origins']==['Await table metadata'],actual
            await page.evaluate('TX.select(0)')
            assert await page.evaluate('TX.flame.profileModel().total')==10
            with tempfile.TemporaryDirectory(prefix='violinoscope-tails-') as tails:
                tail_page = await opened(browser, tail_fixture(Path(tails)), errors)
                assert await tail_page.evaluate('TX.S.timeline')=='unit'
                await tail_page.evaluate("TX.go('timeline','chart')")
                await tail_page.click('#timeline-order summary')
                await tail_page.click('[data-timeline=wall]')
                bounds = await tail_page.evaluate('''() => {
                  const n=TX.nav.model();return {end:n.dMax,runs:n.runs.map(r=>[r.d0,r.d1]),gaps:n.gaps.length,win:TX.nav.win()};
                }''')
                assert bounds['end'] == 38000 and bounds['runs'] == [[0,31500],[33000,38000]], bounds
                assert bounds['gaps'] == 0 and bounds['win'][1] > 38000, bounds
                await tail_page.evaluate('''() => {
                  window.tailLabels=[];const f=CanvasRenderingContext2D.prototype.fillText;
                  CanvasRenderingContext2D.prototype.fillText=function(text,x,y,...rest){
                    if(text==='Long cleanup')tailLabels.push({x,y});return f.call(this,text,x,y,...rest);
                  };
                  TX.go('timeline','chart');TX.nav.set(30000,31000);
                }''')
                await tail_page.wait_for_timeout(300)
                # One track header plus a real span bar, even though more than three intervening roots ended.
                assert len(await tail_page.evaluate('tailLabels')) >= 2
                await tail_page.evaluate("TX.go('timeline','waterfall')")
                await tail_page.wait_for_timeout(100)
                assert await tail_page.locator('.tl-row .nm', has_text='Long cleanup').count() == 2  # Zoom keeps both runs in the row list.
                await tail_page.evaluate('TX.nav.showUnit(12)')
                await tail_page.wait_for_function('TX.nav.win()[0] <= 33000 && TX.nav.win()[1] >= 38000')
                window = await tail_page.evaluate('TX.nav.win()')
                assert window[0] <= 33000 and window[1] >= 38000, window
                await tail_page.evaluate('TX.nav.fitAll()')
                await tail_page.wait_for_function('TX.nav.win()[0] <= 0 && TX.nav.win()[1] >= 38000')
                window = await tail_page.evaluate('TX.nav.win()')
                assert window[0] <= 0 and window[1] >= 38000, window
                await tail_page.close()
            with tempfile.TemporaryDirectory(prefix='violinoscope-delayed-') as delayed:
                await delayed_tail(browser, Path(delayed), errors)
                await overlapping_children(browser, Path(delayed), errors)
            await browser.close()
    assert not errors, errors
    print('Flow checks passed: dependency coverage, inheritance, mixed indicators, waterfall, independent caller/callee flows, long tails, gaps, multiple runs, All and selection')


asyncio.run(main())
