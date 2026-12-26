#!/usr/bin/env python3
"""Exercise path alignment gestures on an offline report with two distinct recordings."""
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

ROOT=Path(__file__).resolve().parents[1]


def fixture(folder):
    for dataset in ('A','B','C'):
        trace=Trace(random.Random(0),0)
        base=1_700_000_000_000_000_000
        def add(name,parent,start,end):
            return trace.span(name,parent,base+start*1000,base+end*1000)
        unit=add('Request','',0,100)
        if dataset=='A':
            wrapper=add('Wrapper',unit,0,55)
            middle=add('Middle',wrapper,0,40)
            sql=add('SQL',middle,0,30)
            add('Independent',wrapper,40,52)
            add('Old',unit,60,78)
        else:
            sql=add('SQL',unit,0,30)
            add('New',unit,60,78)
        add('Parse',sql,2,20)
        add('Common',unit,80,98)
        add('Zero',unit,99,99)
        (folder/f'{dataset}.jsonl').write_text(''.join(json.dumps(s)+'\n' for s in trace.spans))
    target=folder/'report.html'
    subprocess.run([sys.executable,str(ROOT/'violinoscope.py'),*[f'{d}={folder/f"{d}.jsonl"}' for d in 'ABC'],
                    '--group-by','dataset','--unit','Request','--left','A','--right','B','-o',str(target)],
                   check=True,capture_output=True)
    return target.as_uri()


async def checkout_example(browser, folder, errors):
    """Keep the walkthrough in docs/reports.md executable."""
    report=folder/'checkout.html'
    subprocess.run([sys.executable, ROOT/'examples/setup/checkout.py', '-o', report],
                   check=True, capture_output=True)
    page=await opened(browser, report.as_uri(), errors)
    assert await page.evaluate("TX.S.mode==='ms' && TX.report.groups().map(g=>TX.groupName(g.id)).join(',')==='Before,After'")
    await page.click('#open-setup')
    assert await page.inner_text('#setup-unmatched')=='Unmatched 6'
    payment_count="TX.layout.availability('pay').reduce((n,v)=>n+v,0)"
    assert await page.evaluate(payment_count)==48
    paths=page.locator('.setup-path-label')
    await paths.get_by_text('Catalog client',exact=True).click()
    await page.click('#setup-skip')
    assert await page.inner_text('#setup-unmatched')=='Unmatched 3'
    await paths.get_by_text('Card payment',exact=True).click()
    await page.fill('#setup-name','Pay by card')
    assert await page.inner_text('#setup-rename')=='Merge'
    await page.click('#setup-rename')
    assert await page.inner_text('#setup-unmatched')=='Unmatched 1'
    assert await page.evaluate(payment_count)==48
    await page.click('#setup-pending')
    await page.click('#setup-apply')
    await page.wait_for_function('!TX.setup.busy && !TX.setup.dirty')
    assert await page.evaluate(payment_count)==96
    assert await page.evaluate("""() => {
      const {units}=TX.data, before=new Map(), pay=TX.layout.msOf('pay'), fraud=TX.layout.msOf('fraud');
      units.forEach((u,i)=>{if(TX.S.side[u.g]==='left')before.set(u.l,i);});
      return units.every((u,i)=>{
        if (TX.S.side[u.g]==='left') return !fraud[i];
        const j=before.get(u.l);
        return pay[i]===pay[j] && fraud[i]>0 && u.ms-units[j].ms===fraud[i];
      });
    }""")
    await page.close()


async def rename_cases(browser, folder, errors):
    """A shared name can reuse clocks, but not change another occurrence or side."""
    page=await opened(browser,(folder/'report.html').as_uri(),errors)
    checks=await page.evaluate("""async()=>{
      const {alignment:A}=TX, source=TX.layout, first=TX.layout.pathsOf(0);
      const raw=TX.recordedChunk(0), layout=TX.layout;
      const [id]=layout.add(['~pick:Common'],layout.rootKey());
      const rename=(name,groups=A.datasets,from=['Request','Common'])=>Object.fromEntries(
        groups.map(g=>[g,{rules:[{from,to:[...from.slice(0,-1),name]}]}]));
      const same=()=>TX.layout.pathsOf(0)===first && TX.rawSpans(0).flat===TX.recordedSpans(0).flat;
      const results=[];
      await A.apply(rename('Shared'));
      results.push(same(),TX.layout.hasName('Shared'),!TX.layout.hasName('Common'),
        source.hasName('Common'),!source.hasName('Shared'),!TX.layout.availability(id).some(Boolean),
        TX.chunk(0).names!==raw.names,TX.chunk(0).names.includes('Shared'),!raw.names.includes('Shared'));
      results.push(TX.layout.candidates(TX.ROOT2).some(row=>row.label==='Shared'));
      await A.apply(rename('Next'));
      results.push(same(),TX.layout.hasName('Next'),!TX.layout.hasName('Shared'));
      await A.apply({});
      results.push(same(),TX.layout.availability(id).every(Boolean),TX.chunk(0)===raw);
      // Changing only one dataset splits a path. Merging with another name
      // also needs different IDs. Neither can use a dictionary substitution.
      await A.apply(rename('One side',['A']));
      results.push(!same(),TX.layout.hasName('One side'),TX.layout.hasName('Common'));
      await A.apply({});
      const distinct=TX.layout.pathCount;
      await A.apply(rename('Zero'));
      results.push(TX.layout.pathCount===distinct-1,!TX.layout.hasName('Common'));
      await A.apply({});
      await A.apply(rename('Bad parent',A.datasets,['Request','SQL','Common']));
      results.push(!TX.layout.hasName('Bad parent'),TX.layout.hasName('Common'));
      await A.apply({});
      // The new parent in B contributes time and is present for matching.
      // It has no recorded call. A has a real parent with the same path.
      await A.apply({B:{rules:[{from:['Request','SQL'],to:['Request','Wrapper','SQL']}]}});
      const [wrapper]=TX.layout.add(['~pick:Wrapper'],TX.layout.rootKey());
      const d=TX.data.measuredColumns[TX.data.columnIndex.get(wrapper)];
      const at=name=>TX.data.units.findIndex(u=>u.ds===name);
      results.push(d.count[at('A')]===1,d.count[at('B')]===0,d.ms[at('B')]===.03,
        TX.layout.availability(wrapper)[at('B')]===1);
      TX.openCard(wrapper,{left:100,top:100,right:100,bottom:100});
      const card=document.querySelector('#card-pop');
      results.push(card.textContent.includes('child spans'),!card.querySelector('.runs-line b'));
      TX.panel.closeCard();
      TX.layout.undo();
      await A.apply({});
      return results;
    }""")
    assert all(checks),checks
    await page.evaluate("TX.S.side.C='right';TX.render()")
    # Follow the selector from a labeled violin into a cold Setup preview.
    # A single matching path can be selected immediately, even when shared.
    await page.evaluate("""()=>{
      const common=TX.layout.configuredChildren(TX.ROOT)[0];
      TX.layout.rename(common,'Common phase');
      TX.openCard(common,{left:100});
    }""")
    await page.get_by_role('button',name='Find in Setup').click()
    await page.wait_for_function('!TX.setup.preparing')
    assert await page.input_value('#setup-find')=='"Common"'
    assert await page.input_value('#setup-name')=='Common'
    assert await page.get_attribute('#setup-all','aria-pressed')=='true'
    await page.fill('#setup-name','Read / write')
    await page.press('#setup-name','Enter')
    assert '“Common phase” will have no matching spans' in await page.inner_text('#setup-phases')
    # Going back and finding a repeated span keeps the draft intact and
    # lets the reader choose a caller instead of picking one arbitrarily.
    await page.click('[data-tab=violins]')
    await page.evaluate("""()=>{
      const [sql]=TX.layout.add(['~pick:SQL'],TX.ROOT);
      TX.openCard(sql,{left:100});
    }""")
    await page.get_by_role('button',name='Find in Setup').click()
    assert await page.input_value('#setup-find')=='"SQL"'
    assert await page.locator('.setup-path-row').count()==2
    assert await page.is_hidden('#setup-actions')
    assert await page.locator('.setup-path-row[aria-pressed=true]').count()==0
    assert await page.evaluate('TX.setup.dirty')
    # A name highlighted in Spans is also searchable from Setup. Resolve
    # aliases against the current draft. Repeated names need a caller.
    for name in ('Common','SQL'):
        await page.click('[data-tab=spans]')
        await page.locator(f'#spans tr[data-name="{name}"]').first.click()
        await page.click('#open-setup')
        assert await page.inner_text('#setup-highlight')==f'Find “{name}”'
        await page.click('#setup-highlight')
        assert await page.input_value('#setup-find')==f'"{name}"'
        assert await page.evaluate('TX.setup.dirty')
        if name=='Common':
            assert await page.input_value('#setup-name')=='Read / write'
            await page.click('#setup-deselect')
        else:
            assert await page.locator('.setup-path-row').count()==2
            assert await page.is_hidden('#setup-actions')
    await page.evaluate('TX.spans.pick(null)')
    assert await page.is_hidden('#setup-highlight')
    for query in ('"Common"', '"Read / write"'):
        await page.fill('#setup-find',query)
        assert await page.locator('.setup-path-row').count()==1
        assert 'Read / write' in await page.locator('.setup-path-row').inner_text()
    await page.fill('#setup-find','Request / Common')
    assert await page.input_value('#setup-name')=='Read / write'
    await page.fill('#setup-find','Read / write')
    assert await page.locator('.setup-path-row').count()==1
    await page.fill('#setup-find',r'Request / Read \/ write')
    assert await page.locator('.setup-path-row').count()==1
    await page.fill('#setup-name','Common')
    await page.press('#setup-name','Enter')
    assert await page.is_hidden('#setup-phases')
    assert await page.is_disabled('#setup-apply')
    assert await page.inner_text('#setup-rule-count')=='0'
    await page.close()


async def interrupted_search(browser, folder, errors):
    """A delayed lookup cannot select stale rows or change a closed draft."""
    page=await opened(browser,(folder/'report.html').as_uri(),errors)
    await page.evaluate("""()=>{
      TX.S.side.C='off'; TX.go('setup');
      const {batch}=TX.tasks, resume=TX.yieldTask, waiting=[];
      window.holdSearch=()=>{
        TX.tasks.batch=()=>({done:false});
        TX.yieldTask=()=>new Promise(resolve=>waiting.push(resolve));
      };
      window.finishSearch=async()=>{
        TX.tasks.batch=batch; TX.yieldTask=resume;
        // Complete the current request first, then release all stale jobs.
        while (waiting.length) {waiting.pop()();await resume();}
      };
    }""")
    await page.wait_for_function('!TX.setup.preparing')
    await page.evaluate('holdSearch()')
    await page.fill('#setup-find','Request / Common')
    await page.press('#setup-find','Enter')
    await page.fill('#setup-find','"Old"')
    await page.press('#setup-find','Enter')
    assert await page.get_attribute('#setup-paths','aria-busy')=='true'
    assert await page.is_hidden('#setup-actions')
    await page.evaluate('finishSearch()')
    assert await page.input_value('#setup-name')=='Old'
    assert await page.locator('.setup-path-row').count()==1
    assert await page.inner_text('#setup-count')=='1 path'
    await page.click('#setup-destination')
    await page.get_by_role('option').first.wait_for()
    await page.evaluate('holdSearch()')
    await page.fill('#setup-search','New')
    await page.press('#setup-search','Enter')
    assert await page.get_attribute('#setup-options','aria-busy')=='true'
    await page.press('#setup-search','Escape')
    await page.evaluate('finishSearch()')
    assert not await page.evaluate('TX.setup.dirty')
    await page.evaluate('holdSearch()')
    await page.fill('#setup-find','Request / Common')
    await page.click('[data-tab=violins]')
    await page.evaluate('finishSearch()')
    assert not await page.evaluate('TX.setup.preparing')
    await page.click('#open-setup')
    assert await page.input_value('#setup-name')=='Old'
    assert await page.input_value('#setup-find')=='Request / Common'
    await page.close()


async def missing_layout(browser, folder, errors):
    """A missing preset name has a recovery path. A recorded zero is still a match."""
    page=await opened(browser,(folder/'report.html').as_uri(),errors)
    await page.set_viewport_size({'width':320,'height':568})
    await page.evaluate("""()=>{
      const state=TX.layout.state();
      state.main.children=[{id:'empty',span:'Zero',children:[]}];
      TX.layout.load(state);
    }""")
    assert await page.is_hidden('#v-start')
    await page.evaluate("""()=>{
      const state=TX.layout.state();
      state.main.children=Array.from({length:85},(_,i)=>({
        id:'name'+i,span:'Required '+i,name:'Layout label '+i,children:[]
      }));
      TX.layout.load(state);
    }""")
    assert await page.inner_text('#v-start-heading')=='No matching phases'
    for width,height in [(1280,720),(844,390),(320,568)]:
        await page.set_viewport_size({'width':width,'height':height})
        await page.wait_for_function("TX.violins.G.W===innerWidth && TX.violins.G.H===innerHeight")
        assert await page.locator('#v-start').evaluate("""s=>{
          const b=s.getBoundingClientRect(), controls=document.querySelector('#controls').getBoundingClientRect();
          const canvas=document.querySelector('#v-over'), plot=TX.violins.G.V;
          if (innerWidth===1280 && (b.bottom>plot.y1 || b.top<plot.y0)) return false;
          return b.left>=0 && b.top>=controls.bottom && b.bottom<=innerHeight && b.right<=innerWidth &&
            (getComputedStyle(canvas).visibility==='visible')===(innerWidth===1280) &&
            [...s.querySelectorAll('button')].every(button=>{
              const {x,y,width,height}=button.getBoundingClientRect();
              return document.elementFromPoint(x+width/2,y+height/2)?.closest('button')===button;
            });
        }"""),(width,height)
    await page.click('#v-start-close')
    assert await page.is_visible('#v-over') and await page.is_hidden('#v-start')
    await page.evaluate("TX.layout.rename('name0','Another absent phase')")
    await page.click('#v-start-more')
    await page.fill('#setup-find','Request / Old')
    await page.click('#setup-use-name')
    await page.wait_for_selector('#setup-options [role=option]')
    assert await page.locator('#setup-options [role=option]').count()==40
    assert await page.is_hidden('#setup-enter-path')
    await page.fill('#setup-search','Layout label 71')
    await page.press('#setup-search','Enter')
    assert await page.input_value('#setup-name')=='Required 71'
    assert not await page.evaluate('TX.setup.dirty')
    await page.press('#setup-name','Enter')
    await page.click('#setup-apply')
    await page.wait_for_function('!TX.setup.busy && !TX.setup.dirty')
    assert await page.evaluate("TX.layout.availability('name71').includes(1)")
    await page.click('[data-tab=violins]')
    assert await page.is_hidden('#v-start')
    await page.close()


async def download_cases(browser, folder, errors):
    """Portable reports contain exactly the rules the reader chose."""
    page=await opened(browser,(folder/'report.html').as_uri(),errors)
    await page.set_viewport_size({'width':320,'height':568})
    await page.click('#open-setup')
    await page.fill('#setup-find','Request / Old')
    await page.fill('#setup-name','Revised')
    await page.click('#setup-rename')
    await page.evaluate("TX.go('spans')")
    await page.click('#download')
    await page.wait_for_selector('#download-choice:modal')
    assert await page.locator('#download-choice').evaluate(
        'el=>el.scrollWidth===el.clientWidth && el.getBoundingClientRect().bottom<=innerHeight')
    await page.keyboard.press('Escape')
    assert await page.evaluate('TX.setup.dirty && !TX.alignment.spec.A')
    for action in ('current','apply'):
        await page.click('#download')
        async with page.expect_download() as exported:
            await page.click(f'#download-choice [value="{action}"]')
        target=folder/f'draft-{action}.html'
        await (await exported.value).save_as(str(target))
        check=await opened(browser,target.as_uri(),errors)
        name=await check.evaluate('TX.alignment.spec.A?.rules[0].to.at(-1)')
        assert name==('Revised' if action=='apply' else None), name
        assert await page.evaluate('TX.setup.dirty')==(action=='current')
        assert await check.evaluate('!TX.setup.dirty')
        await check.close()
    await page.close()


async def grouped_cases(browser, folder, errors):
    """Compare two fills from one dataset and reopen its compact path filter."""
    data=folder/'groups.jsonl'
    rnd=random.Random(926)
    with data.open('w') as stream:
        for i,group in enumerate(['Stable','Preview']):
            t=Trace(rnd,i)
            unit=t.span('Request','',0,2000000,{'version':group})
            t.span('Common',unit,0,500000)
            other=t.span(group+' work',unit,500000,2000000)
            for j in range(60):
                t.span('Child '+str(j),other,500000+1000*j,501000+1000*j)
            stream.writelines(json.dumps(s)+'\n' for s in t.spans)
    target=folder/'groups.html'
    subprocess.run([sys.executable,str(ROOT/'violinoscope.py'),'Build='+str(data),'--unit','Request',
                    '--group-by','attr:version','--left','Stable','--right','Preview','-o',str(target)],
                   check=True,capture_output=True)
    p=await opened(browser,target.as_uri(),errors)
    await p.click('#open-setup')
    assert await p.locator('.setup-key b').all_text_contents()==['Stable','Preview']
    assert (await p.locator('#setup-columns > span').all_text_contents())[1:]==['Stable','Preview']
    first=p.locator('.setup-path-row').first
    await p.click('#setup-columns [data-sort=right]')
    assert 'Preview work' in await first.inner_text()
    await p.press('#setup-columns [data-sort=right]', 'Enter')
    assert 'Child' in await first.inner_text() and await first.get_attribute('data-fill')=='2'
    await p.click('#setup-columns [data-sort=left]')
    assert 'Stable work' in await first.inner_text()
    assert not await p.evaluate('TX.setup.dirty')
    await p.fill('#setup-find','Request / Common')
    assert await p.inner_text('.setup-sources')=='Applies to all groups in Build'
    assert await p.locator('#setup-selected .setup-side').all_text_contents()==[
        'Left 500 µs (25%)','Right 500 µs (25%)']
    await p.click('#setup-limits summary')
    await p.check('#setup-limits input')
    await p.click('#setup-apply')
    await p.wait_for_function('!TX.setup.busy && !TX.setup.dirty')
    assert await p.evaluate('TX.alignment.spec.Build.subtrees.length')==2
    assert await p.evaluate('TX.layout.pathCount')==2
    saved=folder/'filtered.html'
    saved.write_text(await p.evaluate('async()=>(await TX.download.build()).text()'))
    await p.close()
    p=await opened(browser,saved.as_uri(),errors)
    assert await p.evaluate('TX.layout.pathCount')==2
    await p.click('#open-setup')
    assert 'Every path is shared' in await p.inner_text('#setup-selected')
    assert await p.is_hidden('#setup-help')
    assert await p.is_hidden('#setup-longest')
    await p.locator('.setup-path-row').first.click()
    assert await p.is_hidden('#setup-destination')
    assert await p.is_hidden('#setup-extend')
    assert await p.is_visible('#setup-move')
    await p.click('#setup-move')
    await p.keyboard.press('Escape')
    assert await p.evaluate("document.activeElement.id==='setup-move'")
    await p.click('#setup-skip')
    assert await p.inner_text('#setup-hint')=='Span skipped in the preview.'
    await p.click('#setup-undo')
    await p.click('#setup-limits summary')
    await p.uncheck('#setup-limits input')
    await p.click('#setup-apply')
    await p.wait_for_function('!TX.setup.busy && !TX.setup.dirty')
    assert await p.evaluate('TX.layout.pathCount')==124
    await p.close()


async def scale_cases(browser, folder, errors):
    """Tiny siblings, deep recursion, multiple chunks, and many imported rules."""
    datasets = ['Baseline with a deliberately long label', 'Candidate with a deliberately long label']
    inputs = []
    rnd = random.Random(543)
    for i, dataset in enumerate(datasets):
        path = folder / f'large-{i}.jsonl'
        inputs.append(f'{dataset}={path}')
        with path.open('w') as stream:
            for j in range(110):
                trace = Trace(rnd, j)
                base = 1_700_000_000_000_000_000 + j * 10_000_000
                root = trace.span('Request', '', base, base+4_000_000+i*100_000)
                branch = root
                if j == 0:
                    for _ in range(64):
                        branch = trace.span('Recursive', branch, base, base+2_000_000)
                    for n in range(1500):
                        start = base + 2_000_000 + n * 1000
                        trace.span(f'{i} task {n:04}', root, start, start+1000)
                trace.span('Leaf', branch, base, base+1_000_000)
                stream.writelines(json.dumps(s)+'\n' for s in trace.spans)
    target = folder / 'large.html'
    subprocess.run([sys.executable, str(ROOT/'violinoscope.py'), *inputs,
                    '--group-by', 'dataset', '--unit', 'Request', '-o', str(target)],
                   check=True, capture_output=True)
    p = await opened(browser, target.as_uri(), errors)
    await p.set_viewport_size({'width': 1030, 'height': 605})
    await p.click('#open-setup')
    assert await p.evaluate('TX.chunkCount > 1 && TX.setup.model().nodes.length > 3000')
    # Even a series of instant dictionary changes must return to the
    # browser once the shared budget is exhausted between two parts.
    assert await p.evaluate("""async()=>{
      const {recordedChunk,yieldTask,layout}=TX, request=new AbortController();
      const parts=[];
      let now=0;
      try {
        performance.now=()=>now;
        TX.recordedChunk=k=>{parts.push(k);now+=20;return recordedChunk(k);};
        TX.yieldTask=async()=>{if (parts.length) request.abort();};
        const stopped=await TX.alignment.apply({},null,request.signal)
          .then(()=>false,e=>e.name==='AbortError');
        return stopped && parts.length===1 && parts[0]===0 && TX.layout===layout;
      } finally {
        delete performance.now;TX.recordedChunk=recordedChunk;TX.yieldTask=yieldTask;
      }
    }""")
    await p.evaluate("TX.setRange([0,4])")
    assert 'hides one side' in await p.inner_text('#setup-selected')
    assert await p.inner_text('#setup-datasets')=='Clear time range'
    await p.click('#setup-datasets')
    assert await p.evaluate('!TX.S.range && TX.setup.model().items.some(n=>n.mask===3)')
    assert 0 < await p.locator('.setup-frame').count() < 60
    assert 0 < await p.locator('.setup-path-row').count() < 30
    assert await p.locator('#setup-review').is_hidden()
    # Equal, subpixel paths use the same tie break as the duration list.
    # Inspecting one must leave the saved report and draft unchanged.
    assert await p.inner_text('#setup-longest')=='Inspect longest unmatched path · 1 µs (<0.1%)'
    first=await p.locator('.setup-path-row').first.get_attribute('title')
    await p.press('#setup-longest','Enter')
    assert first.startswith(await p.get_attribute('.setup-full','title')+' · ')
    assert await p.evaluate("!TX.setup.dirty && document.activeElement.id==='setup-deselect'")
    assert await p.is_hidden('#setup-longest')
    await p.press('#setup-deselect','Enter')
    await p.click('#ov-fit')
    assert await p.locator('#setup-apply').evaluate('el=>el.getBoundingClientRect().bottom<=innerHeight')
    ruler=await p.locator('#setup-axis').bounding_box()
    await p.hover('#setup-chart-scroll')
    await p.mouse.wheel(0, 360)
    await p.wait_for_function("document.querySelector('#setup-chart-scroll').scrollTop > 0")
    assert ruler and await p.locator('#setup-axis').bounding_box()==ruler
    assert await p.evaluate('TX.setup.window()') == [0, 1]
    await p.keyboard.down('Control')
    await p.mouse.wheel(0, -180)
    await p.keyboard.up('Control')
    await p.wait_for_function("TX.setup.window()[1]-TX.setup.window()[0] < 1")
    await p.keyboard.press('f')
    assert await p.evaluate('TX.setup.window()') == [0, 1]
    deep = 'Request / ' + 'Recursive / ' * 64 + 'Leaf'
    await p.fill('#setup-find', deep)
    assert 'Recursive ×64' in await p.inner_text('#setup-selected')
    assert await p.get_attribute('.setup-full', 'title') == deep
    assert await p.locator('.setup-frame[aria-pressed=true]').evaluate("""el=>{
      const box=el.closest('#setup-chart-scroll').getBoundingClientRect(), r=el.getBoundingClientRect();
      return box.top<=r.top && r.bottom<=box.bottom+1;
    }""")
    await p.fill('#setup-find', 'Request / 0 task 1499')
    assert await p.input_value('#setup-name') == '0 task 1499'
    await p.click('#setup-destination')
    await p.locator('#setup-options [role=option]').first.wait_for()
    assert await p.locator('#setup-options [role=option]').count() == 40
    await p.keyboard.press('PageDown')
    assert await p.get_attribute('#setup-search', 'aria-activedescendant') == 'setup-option-40'
    await p.keyboard.press('Escape')
    await p.click('#ov-fit')
    await p.fill('#setup-find', '')
    await p.press('#setup-find', 'ArrowDown')
    await p.keyboard.press('End')
    assert '1499' in await p.evaluate('document.activeElement.title')
    await p.keyboard.press('Enter')
    assert await p.input_value('#setup-name') == '1 task 1499'
    await p.evaluate("""async id=>{
      const rules=Array.from({length:75},(_,n)=>({from:['Request','0 task '+String(n).padStart(4,'0')],to:['Request','Renamed '+n]}));
      await TX.alignment.apply({[id]:{rules}});
      const {names}=TX.chunk(0), raw=TX.recordedChunk(0).names;
      if (names===raw || names.length!==raw.length+rules.length ||
          rules.some(({to})=>!names.includes(to[1]) || raw.includes(to[1])))
        throw Error('Each new projected name should be interned exactly once in the display dictionary.');
      TX.render();
    }""", datasets[0])
    assert await p.inner_text('#setup-rule-count') == '75'
    assert await p.locator('.setup-rule').count() == 20
    editor=p.locator('.setup-editor')
    await editor.evaluate('el=>el.scrollTop=el.scrollHeight')
    assert await editor.evaluate('el=>el.scrollTop>0')
    await p.locator('.setup-path-row').first.click()
    assert await editor.evaluate('el=>el.scrollTop===0')
    await p.click('#setup-rule-nav button:last-child')
    assert 'Renamed 20' in await p.locator('.setup-rule').first.inner_text()
    await p.fill('#setup-rule-nav input', 'Renamed 74')
    assert await p.locator('.setup-rule').count() == 1
    await p.click('.setup-rule [data-rule]')
    assert await p.inner_text('#setup-rule-count') == '74'
    await p.click('#setup-apply')
    await p.wait_for_function("document.querySelector('#setup-hint').textContent.startsWith('Rules applied.')")
    rules = await p.evaluate('id=>TX.alignment.spec[id].rules', datasets[0])
    assert len(rules) == 74 and rules[-1]['to'][-1] == 'Renamed 73'
    for width,height in ((320,568),(390,568),(800,568),(801,568),(844,390),(920,540),(980,568),(1280,568)):
        await p.set_viewport_size({'width': width, 'height': height})
        await p.evaluate('()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))')
        assert await p.evaluate("""()=>['#setup','#controls','.setup-browse','.setup-footer'].every(selector=>{
          const el=document.querySelector(selector);
          return el.scrollWidth<=el.clientWidth+1;
        })"""), width
        assert await p.locator('#setup-apply').evaluate("""el=>{
          const r=el.getBoundingClientRect();
          return r.bottom<=innerHeight && r.top>=0 && document.elementFromPoint(r.x+5,r.y+5)===el;
        }"""), (width,height)
        if (width,height)==(844,390):
            assert await p.locator('#setup').evaluate('el=>el.scrollHeight<=el.clientHeight+1')
            await p.click('#setup-jump-rules')
            assert await p.evaluate("document.activeElement.id==='setup-rules-title'")
    await p.close()


async def run():
    with tempfile.TemporaryDirectory() as tmp:
        folder=Path(tmp)
        async with async_playwright() as pw:
            browser=await pw.chromium.launch(args=ARGS)
            errors=[]
            p=await opened(browser,fixture(folder),errors)
            # Exercise user controls with C disabled.
            await p.evaluate("TX.S.side.C='off'; TX.render()")
            original=await p.evaluate('JSON.stringify(TX.recordedChunk(0))')
            # Hold the first batch in each preview. Finish the most recent
            # request first, then release two obsolete previews.
            assert await p.evaluate("""async ()=>{
              const {batch}=TX.tasks, resume=TX.yieldTask, waiting=[];
              try {
                TX.tasks.batch=steps=>steps.next();
                TX.yieldTask=()=>new Promise(resolve=>waiting.push(resolve));
                TX.go('setup');
                if (!TX.setup.preparing || document.querySelector('#setup-loading').hidden) return false;
                // Leave for a synchronous view. Spans also stages a job
                // on the shared queue when this test forces a yield.
                TX.go('timeline','chart');
                if (TX.setup.preparing) return false;
                TX.go('setup');
                TX.setRange([0,.001]);
                if (waiting.length!==3) return false;
                TX.yieldTask=resume;
                waiting.pop()();
                while (TX.setup.preparing) await resume();
                const current=TX.setup.model();
                for (const resolve of waiting) resolve();
                await resume();
                return current.totalMs===0 && TX.setup.model()===current && document.querySelector('#setup-loading').hidden;
              } finally {
                TX.tasks.batch=batch; TX.yieldTask=resume;
                TX.go('violins'); TX.setRange(null);
              }
            }""")
            await p.click('#open-setup')
            assert await p.locator('#open-setup').get_attribute('aria-pressed')=='true'
            assert await p.locator('#overview').is_visible()
            def slab(path):
                return p.locator('.setup-frame').and_(p.get_by_role('button',name=path+' · '))
            async def drag(source,target,cancel=False):
                a=await slab(source).bounding_box();b=await slab(target).bounding_box()
                x=a['x']+a['width']/2;y=a['y']+a['height']/2
                await p.mouse.move(x,y);await p.mouse.down()
                await p.mouse.move(x+6,y,steps=2)
                await p.mouse.move(b['x']+b['width']/2,b['y']+b['height']/2,steps=8)
                if cancel:
                    assert await p.locator('#setup-preview').is_visible()
                    assert await p.locator('[data-over]').count()==1
                    await p.keyboard.press('Escape')
                await p.mouse.up()
            async def apply():
                await p.click('#setup-apply')
                await p.wait_for_function("document.querySelector('#setup-apply').textContent==='Apply rules'")
                hint=await p.inner_text('#setup-hint')
                assert hint=='Rules applied. Timeline keeps the original calls.',hint
            sql='Request / SQL'
            inner='Request / Wrapper / Middle / SQL'
            assert await slab('Request / Old').get_attribute('data-fill')=='1'
            assert await slab('Request / New').get_attribute('data-fill')=='2'
            assert await slab('Request / Common').get_attribute('data-fill')=='3'
            assert await p.get_attribute('#setup-unmatched','aria-pressed')=='true'
            await slab('Request / Common').click()
            assert await p.get_attribute('#setup-all','aria-pressed')=='true'
            assert 'Common' in await p.inner_text('.setup-path-row[aria-pressed=true]')
            assert await p.locator('.setup-summary .setup-side').count()==2
            assert await p.is_disabled('#setup-rename')
            await p.fill('#setup-name','New')
            assert await p.is_visible('#setup-combine')
            assert await p.inner_text('#setup-rename')=='Merge'
            await p.press('#setup-name','Escape')
            assert await p.is_hidden('#setup-combine')
            assert await p.inner_text('#setup-rename')=='Rename'
            await p.click('#setup-deselect')
            # Keep the current preview visible during a long update, with
            # both the mouse and keyboard locked out of the old mapping.
            assert await p.evaluate("""async ()=>{
              const {batch}=TX.tasks;
              TX.tasks.batch=steps=>steps.next();
              try {
                const panel=document.querySelector('#setup'), rows=panel.querySelector('#setup-paths');
                const old=rows.innerText;
                TX.setRange([0,1e9]);
                if (!TX.setup.preparing || rows.innerText!==old || !old ||
                    !rows.closest('[inert]') || !panel.querySelector('.setup-editor').inert) return false;
                while (TX.setup.preparing) await TX.yieldTask();
                return !rows.closest('[inert]') && !panel.querySelector('.setup-editor').inert;
              } finally {TX.tasks.batch=batch; TX.setRange(null);}
            }""")
            # A duration filter changes the graph and badge, never the saved rules.
            await p.evaluate("TX.setRange([0,0.001])")
            assert await p.locator('#setup-clear').is_visible()
            assert await p.locator('#setup-review').is_hidden()
            assert await p.locator('#setup-badge').is_hidden()
            assert await p.evaluate('TX.setup.model().totalMs')==0
            assert not await p.locator('.setup-frame').count()
            await p.click('#setup-clear')
            assert await p.locator('#setup-badge').is_visible()
            await p.click('#setup-limits summary')
            assert await p.is_disabled('#setup-limits [data-id=C]')
            # A large matched-path search may still be scanning the old
            # comparison when the user leaves Setup. It cannot stage a
            # hidden edit or leave the filter checkbox out of sync.
            assert await p.evaluate("""async ()=>{
              const {batch}=TX.tasks, resume=TX.yieldTask;
              let release;
              const input=()=>document.querySelector('#setup-limits [data-id=A]');
              try {
                TX.tasks.batch=steps=>steps.next();
                TX.yieldTask=()=>new Promise(resolve=>{release=resolve;});
                input().click();
                if (!release || !TX.setup.preparing || TX.setup.dirty || !input().closest('[inert]')) return false;
                TX.tasks.batch=batch; TX.yieldTask=resume;
                TX.go('timeline','chart');
                TX.go('setup');
                release();
                await resume();
                return !TX.setup.preparing && !TX.setup.dirty && !input().checked;
              } finally {TX.tasks.batch=batch; TX.yieldTask=resume;}
            }""")
            # Resolving the last difference temporarily disables the
            # Unmatched filter. Undo restores the previous browse mode.
            await p.click('#setup-unmatched')
            for side in ('A','B'):
                await p.check(f'#setup-limits [data-id={side}]')
            assert await p.is_disabled('#setup-unmatched')
            assert await p.get_attribute('#setup-all','aria-pressed')=='true'
            await p.click('#setup-undo')
            assert await p.get_attribute('#setup-unmatched','aria-pressed')=='true'
            await p.click('#setup-undo')
            assert not await p.evaluate('TX.setup.dirty')
            await p.evaluate("TX.S.side.B='off'; TX.render()")
            assert await p.is_disabled('#setup-limits [data-id=A]')
            await p.evaluate("TX.S.side.B='right'; TX.render()")
            await p.click('#setup-limits summary')
            # Inspect both possible matches. Switching direction and moving
            # between pairs never modifies the draft or saved report.
            assert await p.inner_text('#setup-review')=='Review 2 possible matches'
            assert await p.locator('#setup-longest').is_hidden()
            await p.click('#setup-review')
            assert await p.evaluate("document.activeElement.id==='setup-use-match'")
            assert await p.get_attribute('.setup-full','title')==sql
            assert await p.inner_text('#setup-match strong')==inner
            assert await p.inner_text('#setup-match .setup-side')=='Possible match in A'
            assert await p.inner_text('#setup-selected .setup-side')=='Right 30 µs (30%)'
            assert await p.inner_text('#setup-match .setup-side + span')=='30 µs (30%)'
            await p.click('#setup-reverse')
            assert await p.evaluate("document.activeElement.id==='setup-reverse'")
            assert await p.get_attribute('.setup-full','title')==inner
            assert await p.inner_text('#setup-match strong')==sql
            assert await p.inner_text('#setup-match .setup-side')=='Possible match in B'
            await p.click('#setup-next')
            assert await p.get_attribute('.setup-full','title')==sql+' / Parse'
            assert await p.is_disabled('#setup-apply')
            await p.click('#setup-deselect')
            # Search both sides, narrow without throwing away the query, and
            # preview an unambiguous same-name candidate across branches.
            await p.fill('#setup-find','Request / Common')
            await p.click('#setup-unmatched')
            assert await p.input_value('#setup-find')=='Request / Common'
            assert await p.locator('.setup-path-row').count()==0
            await p.click('#setup-all')
            assert await p.locator('.setup-path-row').count()==1
            await p.fill('#setup-find',inner)
            assert await p.locator('#setup-match strong').inner_text()==sql
            await p.press('#setup-use-match','Enter')
            assert await p.evaluate("document.activeElement.id==='setup-pending'")
            assert await slab(sql).get_attribute('data-fill')=='3'
            assert await slab(sql+' / Parse').get_attribute('data-fill')=='3'
            assert await p.inner_text('#setup-impact')=='Unmatched 9 → 5 · Shared 2 → 4'
            assert await p.inner_text('#setup-effect')=='Unmatched 9 → 5'
            assert await p.evaluate('Object.keys(TX.alignment.spec)')==[]
            assert await p.locator('#setup-match').is_hidden()
            await p.keyboard.press('Control+z')
            assert await p.is_disabled('#setup-apply')
            assert await p.is_hidden('#setup-impact')
            assert await p.is_hidden('#setup-effect')
            await p.keyboard.press('Control+Shift+z')
            assert await p.is_enabled('#setup-apply')
            for key in ('button', 'Escape'):
                await p.evaluate("""()=>{
                  const old=TX.yieldTask;
                  window.priorLayout=TX.layout;
                  TX.yieldTask=()=>new Promise(resolve=>{
                    TX.yieldTask=old;window.resumeApply=resolve;
                  });
                }""")
                await p.click('#setup-apply')
                assert await p.is_visible('#setup-stop')
                if key=='button':
                    await p.click('#setup-stop')
                else:
                    await p.keyboard.press(key)
                await p.evaluate('resumeApply()')
                await p.wait_for_function('!TX.setup.busy')
                assert await p.evaluate('TX.layout===priorLayout && TX.setup.dirty && !Object.keys(TX.alignment.spec).length')
                assert await p.is_hidden('#setup-stop')
                assert await p.is_enabled('#setup-apply')
                assert 'draft' in await p.inner_text('#setup-hint')
            await p.click('#setup-discard')
            assert await p.is_disabled('#setup-apply')
            await p.click('#ov-fit')
            await slab('Request / Old').click()
            assert await p.locator('#setup-match').is_hidden()
            await p.fill('#setup-name','This is a draft')
            await p.press('#setup-name','Escape')
            assert await p.input_value('#setup-name')=='Old'
            await p.keyboard.press('?')
            assert await p.locator('#keys').is_visible()
            assert await p.inner_text('#keys details[open] summary')=='Setup'
            await p.keyboard.press('Delete')
            await p.keyboard.press('Escape')
            assert await p.locator('#keys').is_hidden()
            assert not await p.evaluate('TX.setup.dirty')
            assert await slab('Request / Old').get_attribute('aria-pressed')=='true'
            await slab('Request / Wrapper').click()
            await p.click('#setup-extend')
            # Reject an unrelated chain endpoint without zooming away from
            # the selection or silently ending chain mode.
            await p.locator('.setup-path-row').filter(has_text='New').first.click()
            assert 'ancestor' in await p.inner_text('#setup-hint')
            assert await p.evaluate('TX.setup.window()')==[0,1]
            assert await slab('Request / Wrapper').get_attribute('aria-pressed')=='true'
            assert await p.get_attribute('#setup-extend','aria-pressed')=='true'
            # Delete on the rejected frame must not skip the old selection.
            await slab('Request / New').press('Delete')
            assert not await p.evaluate('TX.setup.dirty')
            await drag('Request / Old','Request / New')
            assert 'Request / Old' in await p.locator('.setup-rule[data-pending]').inner_text()
            assert 'A (1)' in await p.locator('#setup-pending').inner_text()
            await p.click('#setup-undo')
            await drag('Request / Old','Request / New',cancel=True)
            assert not await p.locator('[data-target],[data-over],.setup-rule').count()
            assert await p.locator('#setup-preview').is_hidden()
            # Clip New to four pixels. It has no DOM control, but the
            # preview and the actual drop must hit the same painted bar.
            await p.evaluate("""()=>{
              const {x1}=TX.setup.model().find(['Request','New']).bar;
              const w=document.querySelector('#setup-frames').clientWidth;
              TX.setup.setWindow((w*x1-4)/(w-4),1);
            }""")
            assert not await slab('Request / New').count()
            source=await slab('Request / Old').bounding_box()
            box=await p.locator('#setup-frames').bounding_box()
            y=source['y']+source['height']/2
            await p.mouse.move(source['x']+source['width']/2,y)
            await p.mouse.down()
            await p.mouse.move(box['x']+2,y,steps=6)
            assert '→ Request / New' in await p.inner_text('#setup-preview')
            await p.mouse.up()
            assert 'Request / New' in await p.inner_text('.setup-rule')
            await p.click('#setup-undo')
            await p.click('#ov-fit')
            # Sample the drawn frame under its pointer target in both themes.
            for theme in ('light','dark'):
                await p.emulate_media(color_scheme=theme)
                for name,token in [('Old','left'),('New','right'),('Common','flameRoot')]:
                    await p.wait_for_function("""([name,token,theme])=>{
                      const b=[...document.querySelectorAll('.setup-frame')].find(el=>el.textContent===name);
                      const c=document.querySelector('#setup-canvas'), box=c.getBoundingClientRect(), r=b.getBoundingClientRect();
                      const x=Math.floor((r.right-box.left-4)*c.width/box.width);
                      const y=Math.floor((r.bottom-box.top-3)*c.height/box.height);
                      const pixel=c.getContext('2d').getImageData(x,y,1,1).data;
                      const rgb=Array.from(pixel.slice(0,3),v=>v.toString(16).padStart(2,'0')).join('');
                      return TX.T.scheme===theme && TX.T[token]==='#'+rgb && pixel[3]===255;
                    }""",arg=[name,token,theme])
            # Navigate the graph from the keyboard, then merge by touch without a drag.
            await slab('Request / Wrapper').focus()
            await p.keyboard.press('ArrowDown')
            assert await p.evaluate("document.activeElement.title.startsWith('Request / Wrapper / Middle ·')")
            assert 'Wrapper / Middle' in await p.locator('#setup-selected').inner_text()
            await p.keyboard.press('Backspace')
            assert 'Wrapper / Middle' in await p.locator('.setup-rule').inner_text()
            assert await slab('Request / Wrapper / SQL').count()==1
            await p.click('#setup-undo')
            await p.fill('#setup-find',sql)
            old_window=await p.evaluate('TX.setup.window()')
            await p.click('#setup-destination')
            assert 'Middle / SQL' in await p.get_by_role('option').first.inner_text()
            await p.click('#setup-destination')
            assert await p.locator('#setup-search').is_hidden()
            await p.click('#setup-destination')
            await p.fill('#setup-search','Middle')
            await p.keyboard.press('Escape')
            assert await p.locator('#setup-search').is_hidden()
            assert await p.is_disabled('#setup-apply')
            await p.click('#setup-destination')
            await p.fill('#setup-search','Middle / SQL')
            await p.keyboard.press('Enter')
            assert await slab(inner).get_attribute('aria-pressed')=='true'
            assert await p.input_value('#setup-find')==''
            await p.click('#setup-undo')
            assert await p.evaluate('TX.setup.window()')==old_window
            assert await slab(sql).get_attribute('aria-pressed')=='true'
            await p.click('#ov-fit')
            touch=await browser.new_page(has_touch=True,is_mobile=True,viewport={'width':320,'height':568})
            touch.on('pageerror',lambda e: errors.append(str(e)))
            await touch.goto(p.url)
            await touch.wait_for_function('TX.layout.ready')
            await touch.evaluate("TX.S.side.C='off'; TX.render()")
            await touch.tap('#open-setup')
            assert await touch.locator('#open-setup').evaluate('(e)=>e.getBoundingClientRect().right<=innerWidth')
            def touch_slab(path):
                return touch.locator('.setup-frame').and_(touch.get_by_role('button',name=path+' · '))
            assert await touch_slab(sql).evaluate('n=>n.getBoundingClientRect().height>=24')
            assert await touch.evaluate('document.body.scrollWidth===innerWidth')
            # A native vertical swipe on a selectable bar scrolls without
            # picking the bar before the browser delivers pointercancel.
            cdp=await touch.context.new_cdp_session(touch)
            bar=await touch_slab('Request / Wrapper').bounding_box()
            x,y=bar['x']+bar['width']/2,bar['y']+bar['height']/2
            for dy in range(0,61,6):
                await cdp.send('Input.dispatchTouchEvent', {
                    'type':'touchMove' if dy else 'touchStart','touchPoints':[{'x':x,'y':y-dy}]})
            await cdp.send('Input.dispatchTouchEvent',{'type':'touchEnd','touchPoints':[]})
            await cdp.detach()
            await touch.wait_for_function("document.querySelector('#setup-chart-scroll').scrollTop>0")
            assert await touch.is_hidden('#setup-actions')
            await touch.tap('#ov-fit')
            await touch.tap('#setup-jump-find')
            assert await touch.evaluate("document.activeElement.id==='setup-find'")
            await touch.tap('#setup-jump-rules')
            assert await touch.evaluate("document.activeElement.id==='setup-rules-title'")
            # Fit stays outside the scrolled editor and brings back the graph.
            await touch.tap('#ov-fit')
            assert await touch.evaluate("document.querySelector('#setup').scrollTop===0 && TX.setup.window().join()==='0,1'")
            # Never scroll the source path out of view to expose the match.
            await touch.set_viewport_size({'width':568,'height':320})
            for button in ('review','reverse','use-match'):
                await touch.tap('#setup-'+button)
                assert await touch.evaluate("""()=>['.setup-full','#setup-match'].every(selector=>{
                  const el=document.querySelector(selector), r=el.getBoundingClientRect();
                  return el.hidden || (r.top>=document.querySelector('#setup').getBoundingClientRect().top &&
                    r.bottom<=document.querySelector('.setup-footer').getBoundingClientRect().top);
                })"""),button
            assert await touch.inner_text('#setup-effect')=='Unmatched 9 → 5'
            await touch.tap('#setup-undo')
            await touch.tap('#setup-deselect')
            # On short screens the action row can start below the sticky
            # footer. A tap must expose it without another swipe, and chain
            # selection must lead back to the graph.
            for width,height in [(568,320),(568,390),(667,375)]:
                await touch.set_viewport_size({'width':width,'height':height})
                await touch.evaluate("document.querySelector('#setup').scrollTop=0")
                await touch.tap('#ov-fit')
                await touch_slab('Request / Wrapper').tap()
                assert await touch.evaluate("""()=>['deselect','destination','extend','skip'].every(id=>{
                  const el=document.querySelector('#setup-'+id), r=el.getBoundingClientRect();
                  return r.top>=document.querySelector('#setup').getBoundingClientRect().top &&
                    r.bottom<=document.querySelector('.setup-footer').getBoundingClientRect().top &&
                    el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
                })"""), (width,height)
                await touch.tap('#setup-extend')
                assert await touch.evaluate("document.querySelector('#setup').scrollTop===0")
                await touch.tap('#setup-deselect')
            await touch.set_viewport_size({'width':320,'height':568})
            await touch.tap('#setup-jump-find')
            await touch.fill('#setup-find','Wrapper')
            await touch.press('#setup-find','Enter')
            assert await touch.evaluate("document.activeElement.id==='setup-deselect'")
            await touch.tap('#setup-deselect')
            assert await touch.evaluate("document.activeElement.matches('.setup-path-row')")
            assert await touch.input_value('#setup-find')=='Wrapper'
            await touch.fill('#setup-find','')
            await touch.evaluate("document.querySelector('#setup').scrollTop=0")
            await touch.tap('#ov-fit')
            await touch_slab('Request / Wrapper').tap()
            await touch.tap('#setup-extend')
            await touch_slab(inner).tap()
            assert await touch.locator('.setup-frame[aria-pressed=true]').count()==3
            await touch.tap('#setup-destination')
            await touch.get_by_role('option',name='SQL Right',exact=True).tap()
            assert await touch_slab(sql).get_attribute('data-fill')=='3'
            await touch.tap('#setup-pending')
            assert 'Added' in await touch.inner_text('.setup-rule')
            assert 'Pending changes' in await touch.inner_text('#setup-rules-title')
            assert await touch.locator('#setup-rules-title').evaluate("""el=>{
              const {top,bottom}=el.getBoundingClientRect();
              return top>=0 && bottom<=document.querySelector('.setup-footer').getBoundingClientRect().top;
            }""")
            await touch.tap('#setup-show-rules')
            assert await touch.locator('#setup-rules [data-rule]').count()==1
            await touch.tap('#setup-undo')
            assert await touch.locator('#setup-apply').is_disabled()
            await touch_slab(sql).tap()
            await touch.tap('#setup-destination')
            await touch.fill('#setup-search','Middle')
            await touch.get_by_role('option',name='Wrapper / Middle / SQL Left',exact=True).tap()
            assert await touch_slab(inner).get_attribute('data-fill')=='3'
            await touch.close()
            # The shallow path in B can move through both wrappers in A in one drop.
            # The projected child inherits the new full path. C is outside the fills.
            await drag(sql,inner)
            assert not await slab(sql).count()
            assert await slab(inner).get_attribute('data-fill')=='3'
            assert await slab(inner+' / Parse').get_attribute('data-fill')=='3'
            assert await slab('Request / Wrapper / Independent').get_attribute('data-fill')=='1'
            assert await p.locator('#setup-rules [data-rule]').count()==1
            await drag('Request / Wrapper','Request / Wrapper / Independent')
            assert await p.locator('#setup-rules [data-rule]').count()==1
            await apply()
            assert await p.evaluate("TX.alignment.spec.B.rules")==[{
                'from':['Request','SQL'],'to':['Request','Wrapper','Middle','SQL']}]
            assert await p.evaluate("TX.alignment.spec.C===undefined")
            assert await p.evaluate("""()=>{
              const i=TX.data.units.findIndex(u=>u.ds==='B'), {flat,names}=TX.rawSpans(i), paths=[];
              for(let j=0;j<flat.length;j+=5) paths.push([...(paths[flat[j+1]] || []),names[flat[j]]]);
              return paths.some(p=>p.join('/')==='Request/Wrapper/Middle/SQL/Parse');
            }""")
            assert await p.evaluate('JSON.stringify(TX.recordedChunk(0))')==original
            # After a move, skipping the shared wrapper keeps both children together.
            await slab(inner).click()
            await p.click('#setup-skip')
            promoted='Request / Wrapper / Middle / Parse'
            assert await slab(promoted).get_attribute('data-fill')=='3'
            await apply()
            assert await p.evaluate("TX.alignment.spec.B.rules[0].promoteTo")==['Request','Wrapper','Middle']
            assert await p.evaluate('''()=>{
              const i=TX.data.units.findIndex(u=>u.ds==='B'), {flat,names}=TX.rawSpans(i), paths=[];
              for(let j=0;j<flat.length;j+=5) paths.push([...(paths[flat[j+1]] || []),names[flat[j]]]);
              return paths.some(p=>p.join('/')==='Request/Wrapper/Middle/Parse');
            }''')
            portable=folder/'promoted.html'
            portable.write_text(await p.evaluate('async()=>(await TX.download.build()).text()'))
            check=await opened(browser,portable.as_uri(),errors)
            await check.click('#open-setup')
            assert await check.get_by_role('button',name=promoted+' · Both').count()==1
            await check.close()
            await p.click('#setup-undo')
            await p.click('#setup-undo')
            await apply()
            assert await slab(sql).get_attribute('data-fill')=='2'
            await drag('Request / Old','Request / New')
            assert await slab('Request / New').get_attribute('data-fill')=='3'
            assert not await slab('Request / Old').count()
            await p.click('#setup-undo')
            await drag('Request / Old','Request / Common')
            assert await slab('Request / Common').get_attribute('data-fill')=='3'
            await p.click('#setup-undo')
            await drag('Request / Old','Request / Wrapper')
            assert await p.locator('#setup-apply').is_disabled()
            # A custom destination creates a virtual parent. Editing that parent
            # rewrites the original mapping without introducing recorded spans.
            await slab('Request / Old').click()
            await p.click('#setup-destination')
            await p.click('#setup-enter-path')
            await p.fill('#setup-path','Request / Planning / Old')
            await p.press('#setup-path','Enter')
            await slab('Request / Planning').click()
            await p.fill('#setup-name','Build')
            await p.press('#setup-name','Enter')
            assert await slab('Request / Build / Old').count()==1
            await slab('Request / Build').click()
            await p.keyboard.press('Backspace')
            assert await slab('Request / Old').count()==1
            for _ in range(3):
                await p.click('#setup-undo')
            assert await p.locator('#setup-apply').is_disabled()
            await slab('Request / Wrapper').click()
            await slab(inner).click(modifiers=['Shift'])
            assert await p.locator('.setup-frame[aria-pressed=true]').count()==3
            await drag(inner,sql)
            assert await slab(sql).get_attribute('data-fill')=='3'
            assert await slab(sql+' / Parse').get_attribute('data-fill')=='3'
            assert await slab('Request / Wrapper / Independent').count()==1
            assert await p.locator('#setup-rules [data-rule]').count()==1
            await slab('Request / Wrapper').click()
            await p.keyboard.press('Backspace')
            assert await slab('Request / Independent').is_visible()
            await slab('Request / Common').click()
            await p.fill('#setup-name','Read / validate')
            await p.press('#setup-name','Enter')
            assert await p.locator('.setup-frame').get_by_text('Read / validate',exact=True).count()==1
            assert await p.locator('#setup-rules [data-rule]').count()==4
            await apply()
            projected="""()=>{const r=TX.alignment.review(TX.alignment.spec,TX.S.side);
              return Object.fromEntries([...r.paths].map(([id,rows])=>[id,[...rows.values()].map(s=>s.to)]));}"""
            paths=await p.evaluate(projected)
            assert ['Request','Independent'] in paths['A']
            assert ['Request','SQL','Parse'] in paths['A']
            assert ['Request','Read / validate'] in paths['B']
            assert ['Request','Common'] in paths['C']
            assert await p.evaluate('JSON.stringify(TX.recordedChunk(0))')==original
            await p.click('[data-tab=profile]')
            assert await p.evaluate("[...TX.comparison.paths().nodes.values()].some(n=>n.name==='Read / validate')")
            await p.reload()
            await p.wait_for_function('TX.layout.ready')
            assert await p.evaluate(projected)==paths
            saved=folder/'saved.html'
            saved.write_text(await p.evaluate('async()=>(await TX.download.build()).text()'))
            other=await opened(browser,saved.as_uri(),errors)
            assert await other.evaluate(projected)==paths
            await other.click('#open-setup')
            await other.locator('#setup-rules [data-rule]').first.click()
            assert await other.locator('#setup-rules [data-rule]').count()==3
            await other.click('#setup-pending')
            assert await other.locator('.setup-rule').count()==1
            assert 'Removed' in await other.inner_text('.setup-rule')
            assert await other.locator('.setup-rule del').count()==1
            await other.click('#setup-undo')
            assert await other.is_hidden('#setup-pending')
            await p.click('#open-setup')
            await p.click('#setup-limits summary')
            await p.check('#setup-limits [data-id=A]')
            await p.click('#setup-pending')
            assert 'Filter enabled' in await p.inner_text('.setup-rule')
            await p.click('#setup-show-rules')
            await p.evaluate("TX.S.side.B='off'; TX.render()")
            assert await p.is_enabled('#setup-limits [data-id=A]')
            await p.uncheck('#setup-limits [data-id=A]')
            assert await p.is_disabled('#setup-limits [data-id=A]')
            assert await p.is_disabled('#setup-apply')
            await p.click('#setup-undo')
            assert await p.is_checked('#setup-limits [data-id=A]')
            await p.evaluate("TX.S.side.B='right'; TX.render()")
            await apply()
            assert await p.evaluate('TX.alignment.spec.A.only')
            await p.fill('#setup-find','Request / Zero')
            assert 'Zero' in await p.locator('#setup-selected').inner_text()
            assert (await p.evaluate('TX.setup.window()'))!=[0,1]
            await p.click('#ov-fit')
            assert await p.evaluate('TX.setup.window()')==[0,1]
            # Keep the old recording, phase state and prepared distributions
            # consistent until the replacement index can be committed.
            transaction=await other.evaluate("""async()=>{
              const L=TX.layout, old=TX.alignment.spec;
              const config={A:{rules:[{from:['Request','Old'],to:['Request','Renamed']}]}};
              const i=TX.data.units.findIndex(u=>u.ds==='A');
              // Abort after the private index is complete, at the last
              // point before the new measurements could be published.
              const request=new AbortController();
              const stopped=await TX.alignment.apply(config,message=>{
                if (message.includes('measurements')) request.abort();
              },request.signal).then(()=>false,e=>e.name==='AbortError');
              const canceled=stopped && TX.layout===L && TX.alignment.spec===old;
              L.fresh();
              const [id]=L.add(['~pick:Old'],L.rootKey());
              const distribution=()=>TX.prepare('share',false).model.cols[1].halves.left.v[0];
              const before=distribution(), spans=TX.rawSpans(i), change=TX.alignment.apply(config);
              const stable=TX.alignment.spec===old && TX.rawSpans(i).flat===spans.flat && TX.layout===L;
              L.rename(id,'Work');
              L.setFactor(id,.5);
              const busy=await TX.alignment.apply({}).then(()=>false,()=>true);
              await change;
              const next=TX.layout, after=distribution(), kept=next.label(id)==='Work' && TX.S.factors.get(id)===.5;
              const undone=next.undo() && !TX.S.factors.has(id) && next.undo() && next.label(id)==='Old';
              const state=next.state();
              state.main.children=['x','y'].map(id=>({group:id,id,children:[{id:id+'z',span:'Conflict',children:[]}]}));
              next.load(state);
              const failure=await TX.alignment.apply({A:{rules:[{from:['Request','Old'],to:['Request','Conflict']}]}})
                .then(()=>false,()=>true);
              const intact=TX.layout===next && TX.alignment.spec===config && TX.rawSpans(i).names.includes('Renamed');
              return {canceled,stable,busy,kept,undone,before,missing:!Number.isFinite(after),failure,intact};
            }""")
            assert all(transaction.values()) and abs(transaction['before']-.18)<1e-6,transaction
            await rename_cases(browser, folder, errors)
            await checkout_example(browser, folder, errors)
            await interrupted_search(browser, folder, errors)
            await missing_layout(browser, folder, errors)
            await download_cases(browser, folder, errors)
            await grouped_cases(browser, folder, errors)
            await scale_cases(browser, folder, errors)
            assert not errors,errors
            await browser.close()
    print('Setup flame graph: presence, drag, chain merge, shared rename, promotion, strict filtering, undo, zoom, reload and offline export passed')


if __name__=='__main__':
    asyncio.run(run())
