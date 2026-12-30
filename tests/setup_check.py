#!/usr/bin/env python3
"""Exercise the shared Setup tree, measured effects and portable recordings."""
import argparse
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



SETTLED = '!TX.setup.busy && !TX.setup.dirty && !TX.setup.preparing'


async def settled(page):
    await page.wait_for_function(SETTLED)
    await page.evaluate('TX.layout.check()')


def label(page, path):
    return page.locator(f'.setup-path-label[aria-label="{path}"]')


def row(page, path):
    return page.locator('.setup-path-row', has=label(page, path))


async def rename(page, text):
    await page.click('#setup-edit')
    await page.fill('#setup-name', text)
    await page.press('#setup-name', 'Enter')


async def checkout_example(browser, folder, errors):
    """Keep the walkthrough in docs/reports.md executable."""
    report=folder/'checkout.html'
    subprocess.run([sys.executable, ROOT/'examples/setup/checkout.py', '-o', report],
                   check=True, capture_output=True)
    page=await opened(browser, report.as_uri(), errors)
    assert await page.evaluate("TX.S.mode==='ms' && TX.report.groups().map(g=>TX.groupName(g.id)).join(',')==='Before,After'")
    await page.click('#open-setup')
    await settled(page)
    payment_count="TX.layout.availability('pay').reduce((n,v)=>n+v,0)"
    assert await page.evaluate(payment_count)==48
    assert await page.is_hidden('#setup-tools')
    await label(page,'Checkout / Load prices').click()
    assert await page.locator('.setup-path-row.related').count()==1
    await label(page,'Checkout / Catalog client').click()
    await page.click('#setup-skip')
    await label(page,'Checkout / Card payment').click()
    await page.click('#setup-edit')
    await page.fill('#setup-name','Pay by card')
    assert await page.inner_text('#setup-rename')=='Merge'
    await page.click('#setup-rename')
    await settled(page)
    assert await row(page,'Checkout / Fraud check').locator('.absent').count()==1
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
    await page.click('[data-tab=violins]')
    await page.click('[data-phase-view=table]')
    for width in (784, 375):
        await page.set_viewport_size(dict(width=width, height=610))
        await page.wait_for_function("""() => {
          const head=document.querySelector('.phase-table th.phase-name');
          const marker=document.querySelector('.phase-table [data-sort=left] svg');
          return head && head.scrollWidth<=head.clientWidth && marker.getBoundingClientRect().width===12;
        }""")
        await page.locator('#phase-overview [data-level=all]').click()
    payment = page.locator('#phase-overview [data-phase=pay] td.phase-group')
    assert await payment.all_text_contents() == ['52 ms', '52 ms']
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
      // Changing only the matched subtrees preserves a proven global
      // alias. Even an explicitly excluded rename is still admitted.
      const shared=rename('Shared');
      await A.apply(shared);
      const limited={...shared,A:{...shared.A,only:true,subtrees:[
        {from:['Request','Old'],keep:false},{from:['Request','Common'],keep:false}]}};
      const raws=TX.data.units.map((_,i)=>TX.recordedSpans(i).flat);
      function current() {
        return TX.data.units.map((_,i)=>{
          const {flat,names}=TX.rawSpans(i), span=[];
          for(let j=0;j<flat.length;j+=5)span.push([names[flat[j]],...flat.slice(j+1,j+5)]);
          return span;
        });
      }
      await A.apply(limited);
      const filtered=current();
      results.push(!TX.layout.hasName('Old'),TX.layout.hasName('Shared'),
        filtered.every(rows=>rows.some(row=>row[0]==='Shared')),
        raws.every((rows,i)=>(rows===TX.rawSpans(i).flat)===(TX.data.units[i].ds!=='A')));
      await A.apply(shared);
      results.push(TX.layout.hasName('Old'),raws.every((rows,i)=>rows===TX.rawSpans(i).flat));
      // A filtered index may have lost the reverse alias. Subsequent
      // global edits must still use the original name as their source.
      await A.apply(rename('After filter'));
      results.push(!TX.layout.hasName('Shared'),TX.layout.hasName('After filter'),
        current().every(rows=>rows.some(row=>row[0]==='After filter')));
      // Freshly decoded rules take the full projection path.
      await A.apply(structuredClone(limited));
      results.push(JSON.stringify(filtered)===JSON.stringify(current()));
      await A.apply({});
      // Short allowlists can describe the same filter. Share unchanged
      // rows only when every admitted destination preserves the rename.
      const allow=to=>({...shared,A:{...shared.A,only:true,
        admitted:[{from:['Request','Old'],to}]}});
      const keepOld=allow(['Request','Old']);
      await A.apply(shared);
      await A.apply(keepOld);
      const listed=current();
      results.push(listed[0].map(row=>row[0]).join(',')==='Request,Old,Shared',
        raws.every((rows,i)=>(rows===TX.rawSpans(i).flat)===(TX.data.units[i].ds!=='A')));
      await A.apply(structuredClone(keepOld));
      results.push(JSON.stringify(listed)===JSON.stringify(current()));
      await A.apply({});
      await A.apply(shared);
      await A.apply(allow(['Request','New parent','Old']));
      results.push(TX.layout.hasName('New parent'),TX.layout.hasName('Shared'));
      await A.apply({});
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
    common = await page.evaluate("""()=>{
      const common=TX.layout.configuredChildren(TX.ROOT)[0];
      TX.layout.rename(common,'Common phase');
      TX.openCard(common,{left:100});
      return common;
    }""")
    header = page.locator('#card-pop .card-top')
    assert await header.locator('h3').inner_text() == 'Common phase'
    assert await header.locator('h3 + .recorded-name').inner_text() == 'Common'
    callers = header.get_by_role('button', name='View callers')
    paths = header.get_by_role('button', name='Find in Setup')
    close = header.get_by_role('button', name='Close')
    assert (await callers.bounding_box())['y'] == (await paths.bounding_box())['y'] == (await close.bounding_box())['y']
    await callers.click()
    await page.wait_for_function("TX.S.prof==='callers' && TX.S.profileRoot==='Common'")
    await page.click('[data-tab=violins]')
    await page.evaluate('id=>TX.openCard(id,{left:100})',common)
    await paths.click()
    await page.wait_for_function('!TX.setup.preparing')
    assert await page.input_value('#find-input')=='"Common"'
    assert await page.inner_text('.picked .setup-path-label')=='Common'
    await rename(page, 'Read / write')
    await settled(page)
    assert '“Common phase” has no matching spans' in await page.inner_text('#toast')
    await page.click('[data-tab=violins]')
    await page.evaluate("""()=>{
      const [sql]=TX.layout.add(['~pick:SQL'],TX.ROOT);
      TX.openCard(sql,{left:100});
    }""")
    assert await header.locator('.recorded-name').count() == 0
    await page.get_by_role('button',name='Find in Setup').click()
    await settled(page)
    assert await page.input_value('#find-input')=='"SQL"'
    assert await page.locator('.setup-path-label',has_text='SQL').count()==2
    assert await page.is_hidden('#setup-tools')
    await page.keyboard.press('/')
    await page.fill('#find-input','"Common"')
    await settled(page)
    assert await page.inner_text('.picked .setup-path-label')=='Read / write'
    await page.click('#setup-move')
    assert await page.input_value('#setup-name')==r'Request / Read \/ write'
    await page.press('#setup-name','Escape')
    await page.close()


async def missing_layout(browser, folder, errors):
    """A missing preset name has a recovery path. A recorded zero is still a match."""
    page=await opened(browser,(folder/'report.html').as_uri(),errors)
    await page.set_viewport_size({'width':320,'height':568})
    await page.evaluate("""()=>{
      const state=TX.layout.state();
      state.main.children=[{id:'empty',span:'Zero',name:'LongLabel'.repeat(7),children:[]}];
      TX.layout.load(state);
    }""")
    assert await page.is_hidden('#v-start')
    await page.evaluate("TX.openCard('empty',{left:100})")
    assert await page.locator('#card-pop').evaluate("""card => {
      const box = s => card.querySelector(s).getBoundingClientRect();
      const raw = box('.recorded-name'), tools = box('.card-tools');
      return box('h3').bottom <= raw.top && raw.bottom <= tools.top &&
        tools.bottom <= box('.totals').top && card.scrollWidth === card.clientWidth;
    }""")
    await page.keyboard.press('Escape')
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
    await page.keyboard.press('/')
    await page.fill('#find-input','Request / Old')
    await rename(page,'Required 71')
    await settled(page)
    assert await page.evaluate("TX.layout.availability('name71').includes(1)")
    await page.click('[data-tab=violins]')
    assert await page.is_hidden('#v-start')
    await page.close()


async def grouped_cases(browser, folder, errors):
    """Two display groups from one recording share one editable column."""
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
    await settled(p)
    assert await p.locator('.setup-heading').all_text_contents()==['Build']
    await label(p,'Request / Common').click()
    await rename(p,'Shared')
    await settled(p)
    assert await p.evaluate("Object.keys(TX.alignment.spec).join()==='Build'")
    assert await p.evaluate("TX.data.units.every((u,i)=>TX.rawSpans(i).names.includes('Shared'))")
    await p.click('#setup-reset')
    await settled(p)
    assert await p.evaluate('TX.chunk(0)===TX.recordedChunk(0)')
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
    await settled(p)
    assert await p.evaluate('TX.chunkCount > 1 && TX.layout.pathCount > 3000')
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
    await p.click('#setup-expand')
    await settled(p)
    # Scroll through overlapping windows in both directions. Keep a
    # focused button mounted and the logical rows in exact screen order.
    assert await p.evaluate("""async()=>{
      const box=document.querySelector('#setup-paths'), body=document.querySelector('#setup-rows');
      const name=body.children[10].querySelector('.setup-path-label');
      name.focus();
      for (const y of [136,238,102,0,204,68,0]) {
        box.scrollTop=y;
        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
        if (document.activeElement!==name || !name.isConnected) return false;
        const rows=Array.from(body.children);
        if (!rows.every((r,i)=>+r.dataset.i===+rows[0].dataset.i+i && r.offsetTop===+r.dataset.i*31))
          return false;
      }
      return true;
    }""")
    await p.locator('#setup-paths').evaluate('el=>el.scrollTop=el.scrollHeight')
    await label(p, 'Request / 1 task 1499').wait_for()
    assert await p.locator('.setup-path-row').count()<40
    await p.keyboard.press('/')
    await p.fill('#find-input','"Leaf"')
    await settled(p)
    await p.press('#find-input','Enter')
    assert await p.locator('.picked .setup-path-label').inner_text()=='Leaf'
    await p.keyboard.press('/')
    await p.fill('#find-input','1 task 1421')
    await settled(p)
    assert await p.locator('.picked .setup-path-label').inner_text()=='1 task 1421'
    await rename(p,'Moved')
    await settled(p)
    await p.keyboard.press('/')
    await p.fill('#find-input','"1 task 1421"')
    await settled(p)
    assert await p.locator('.picked .setup-path-label').inner_text()=='Moved'
    await p.locator('#find-input').blur()
    await p.keyboard.press('Control+z')
    await settled(p)
    assert await p.evaluate('!Object.keys(TX.alignment.spec).length')
    await p.close()


async def transaction(browser, folder, errors):
    other=await opened(browser,(folder/'report.html').as_uri(),errors)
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
      const distribution=()=>TX.prepare('share',false).model.cols[1].series[0].v[0];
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
    await other.close()


async def compiler_example(browser, folder, errors):
    """Four input columns, three placements, one measured comparison."""
    report = folder / 'compilers.html'
    subprocess.run([sys.executable, ROOT/'examples/setup/compilers.py', '-o', report],
                   check=True, capture_output=True)
    page = await opened(browser, report.as_uri(), errors)
    raw = await page.evaluate('JSON.stringify(TX.recordedChunk(0))')
    await page.click('#open-setup')
    await settled(page)
    assert await page.locator('.setup-heading').all_text_contents() == ['Main', 'Next', 'Lab', 'Fork']
    assert await page.locator('#overview').is_hidden()
    assert await page.locator('#comparison-presets').is_hidden()
    assert await page.is_hidden('#setup-tools')
    assert not await page.locator('#setup-merge').count()
    assert await page.locator('.setup-path-row.split').count() == 4
    assert not await page.locator('.setup-path-label', has_text='Push predicates').count()
    calls = """name=>TX.comparison.paths().nodes.filter(n=>n.name===name)
        .map(n=>[n.value.count,TX.comparison.speed(n.value)])"""
    assert await page.evaluate(calls, 'Run rules') == [[0, 'N/A']] * 3

    # Adopt any of the three routes and commit all its changes together.
    rules = page.locator('.setup-path-label', has_text='Run rules')
    for i in (0, 1, 2):
        target = rules.nth(i)
        if await target.get_attribute('aria-pressed') != 'true':
            await target.click()
        assert await page.locator('.setup-path-row.related').count() == 2
        await target.press('m')
        await settled(page)
        assert await rules.count() == 1
        assert await page.evaluate(calls, 'Run rules') == [[64, '1.29×']]
        assert await page.evaluate(calls, 'Push predicates') == [[64, '2.05×']]
        assert await row(page, 'Compile query / Verify plan').locator('button.setup-cell').count() == 1
        assert await page.evaluate('JSON.stringify(TX.recordedChunk(0))') == raw
        await page.keyboard.press('Control+z')
        await settled(page)
        assert await rules.count() == 3
        assert await page.evaluate(calls, 'Run rules') == [[0, 'N/A']] * 3

    # A shared parent remains editable. First lift just one dataset.
    parent = 'Compile query / Optimize / Rewrite'
    middle = 'Compile query / Optimize / Run rules'
    inner = parent + ' / Run rules'
    outer = 'Compile query / Run rules'
    # Pull a moved contributor out of a match without touching its peers.
    async def detach(mark, caption):
        bounds = await mark.bounding_box()
        await page.mouse.move(bounds['x'] + bounds['width'] / 2, bounds['y'] + bounds['height'] / 2)
        await page.mouse.down()
        await page.mouse.move(bounds['x'] + 8, bounds['y'] + 8, steps=4)
        target = page.locator('#setup-detach')
        assert await target.inner_text() == caption
        await target.hover()
        await page.mouse.up()
        await settled(page)
        assert await target.is_hidden()

    await label(page, inner).click()
    await page.keyboard.press('m')
    await settled(page)
    await detach(row(page, inner).locator('button.setup-cell').last, 'Restore ' + outer)
    assert await row(page, outer).locator('button.setup-cell').count() == 1
    assert await row(page, inner).locator('button.setup-cell').count() == 3
    assert await page.evaluate('Object.keys(TX.alignment.spec)') == ['Lab']
    await page.click('#setup-reset')
    await settled(page)

    # An original match can be split by naming it. The field begins at the
    # name, leaving the tree guides and the other datasets visible.
    await detach(row(page, parent).locator('button.setup-cell').first, 'Separate with a new name…')
    assert await page.input_value('#setup-name') == 'Rewrite'
    assert await page.evaluate("""() => {
      const fold = document.querySelector('.picked .setup-fold').getBoundingClientRect();
      const field = document.querySelector('#setup-name').getBoundingClientRect();
      return field.x >= fold.right && field.x <= fold.right+2 && Math.abs(field.y-fold.y)<4;
    }""")
    await page.fill('#setup-name', 'Different')
    await page.press('#setup-name', 'Enter')
    await settled(page)
    assert await row(page, 'Compile query / Optimize / Different').locator('button.setup-cell').count() == 1
    assert await row(page, parent).locator('button.setup-cell').count() == 3
    await page.keyboard.press('Control+z')
    await settled(page)
    assert await row(page, parent).locator('button.setup-cell').first.get_attribute('aria-pressed') == 'true'
    assert await page.text_content('.setup-heading[data-selected]') == 'Main'
    await page.click('#setup-skip')
    await settled(page)
    assert await page.evaluate('Object.keys(TX.alignment.spec)') == ['Main']
    assert await row(page, middle).locator('button.setup-cell').count() == 2
    assert await row(page, parent).locator('button.setup-cell').count() == 3
    await page.keyboard.press('Control+z')
    await settled(page)
    await label(page, parent).click()
    await page.click('#setup-skip')
    await settled(page)
    assert await page.evaluate('Object.keys(TX.alignment.spec).length') == 4
    assert await row(page, middle).locator('button.setup-cell').count() == 3
    await page.click('#setup-reset')
    await settled(page)
    await page.keyboard.press('Control+z')
    await settled(page)
    assert await rules.count() == 2
    await page.keyboard.press('Control+Shift+z')
    await settled(page)
    assert await rules.count() == 3

    # A mark carries one contributor, a label carries the remaining branch.
    await row(page, inner).locator('button.setup-cell').first.drag_to(label(page, middle))
    await settled(page)
    assert await page.evaluate('Object.keys(TX.alignment.spec)') == ['Main']
    await label(page, inner).drag_to(label(page, middle))
    await settled(page)
    assert await row(page, middle).locator('button.setup-cell').count() == 3
    await label(page, outer).click()
    await label(page, middle).press('Shift+Enter')
    await settled(page)
    assert await page.evaluate(calls, 'Run rules') == [[64, '1.29×']]
    assert await page.evaluate('JSON.stringify(TX.recordedChunk(0))') == raw
    assert '/ Rewrite / Run rules' in await row(page, middle).locator('button.setup-cell').first.get_attribute('title')

    await page.click('[data-tab=profile]')
    await page.click('[data-prof=compare]')
    await page.wait_for_function('!TX.viewLoader.busy')
    assert await page.evaluate("""()=>TX.flame.profileModel().sync.rects
      .filter(r=>r.node.name==='Run rules').map(r=>TX.comparison.speed(r.node.value))""") == ['1.29×']
    await page.click('[data-tab=timeline]')
    await page.wait_for_function('!TX.viewLoader.busy')
    assert await page.evaluate("""()=>{
      const i=TX.data.units.findIndex(u=>u.ds==='Main');
      function caller({flat,names}) {
        for(let r=0;r<flat.length;r+=5) if(names[flat[r]]==='Run rules')
          return names[flat[5*flat[r+1]]];
      }
      return [caller(TX.recordedSpans(i)),caller(TX.rawSpans(i))];
    }""")==['Rewrite','Optimize']

    # A persisted alignment survives reopening. Unrelated query filters
    # and display roles still use the same tree and dataset identities.
    await page.reload()
    await page.wait_for_function('TX.layout.ready')
    await page.evaluate("""()=>{
      TX.S.side.Main='off';TX.S.side.Next='extra';TX.setRange([0,.001]);TX.go('setup');
    }""")
    await settled(page)
    await page.click('#setup-expand')
    assert await row(page, middle).locator('button.setup-cell').count() == 4
    await page.locator('.setup-heading').first.click()
    await page.click('#setup-restore')
    await settled(page)
    assert await row(page, inner).locator('button.setup-cell').count() == 1
    assert await page.evaluate("TX.S.side.Main==='off' && TX.S.range[1]===.001")
    await page.close()


async def edit_cases(browser, folder, errors):
    page = await opened(browser, (folder/'report.html').as_uri(), errors)
    await page.click('#open-setup')
    await settled(page)
    before = await page.evaluate('JSON.stringify(TX.recordedChunk(0))')
    old = label(page, 'Request / Old')
    new = label(page, 'Request / New')
    await label(page, 'Request / SQL').click()
    picked = await page.locator('.picked .setup-path-label').get_attribute('title')
    await row(page,'Request / Old').locator('.absent').first.click()
    assert await page.locator('.picked .setup-path-label').get_attribute('title') == picked
    # A canceled pointer has no effect, even when released on a valid target.
    start, end = await old.bounding_box(), await new.bounding_box()
    await page.mouse.move(start['x']+8, start['y']+12)
    await page.mouse.down()
    await page.mouse.move(end['x']+8, end['y']+12, steps=6)
    assert await page.locator('.setup-path-row[data-over]').count() == 1
    await page.keyboard.press('Escape')
    await page.mouse.up()
    assert not await page.evaluate('TX.setup.dirty')
    await old.drag_to(new)
    await settled(page)
    assert await page.evaluate("!TX.layout.hasName('Old') && TX.layout.hasName('New')")
    await page.keyboard.press('Control+z')
    await settled(page)
    assert await page.evaluate("TX.layout.hasName('Old')")
    # A destination that doesn't exist in any recording creates a new parent.
    await old.click()
    await page.click('#setup-move')
    await page.fill('#setup-name', 'Wrong unit / Name')
    assert await page.is_disabled('#setup-rename')
    await page.fill('#setup-name', r'Request / Shared \/ parent / Analyze')
    await page.press('#setup-name', 'Enter')
    await settled(page)
    assert await page.evaluate("TX.layout.hasName('Shared / parent') && TX.layout.hasName('Analyze')")
    await page.click('#setup-expand')
    await page.locator('.setup-path-label', has_text='Shared / parent').click()
    await rename(page, 'Planning')
    await settled(page)
    assert await page.evaluate("TX.alignment.spec.A.rules[0].to.join('/')==='Request/Planning/Analyze'")
    await label(page, 'Request / Planning').click()
    await page.click('#setup-skip')
    await settled(page)
    assert await page.evaluate("TX.alignment.spec.A.rules[0].to.join('/')==='Request/Analyze'")
    await page.click('#setup-reset')
    await settled(page)
    # Strict mode snapshots all recordings even when one is off.
    await page.evaluate("TX.S.side.C='off';TX.render()")
    await page.locator('.setup-heading').first.click()
    await page.check('#setup-only')
    await settled(page)
    assert await page.evaluate("TX.alignment.spec.A.only && !TX.layout.hasName('Wrapper')")
    await page.uncheck('#setup-only')
    await settled(page)
    assert await page.evaluate("TX.layout.hasName('Wrapper') && TX.chunk(0)===TX.recordedChunk(0)")
    assert await page.evaluate('JSON.stringify(TX.recordedChunk(0))') == before
    await page.close()


async def narrow_screen(browser, folder, errors):
    """Keep groups stable and reach individual recordings on a touch screen."""
    inputs = [f'D{i+1}={folder/("A" if i%2==0 else "B")}.jsonl' for i in range(14)]
    target = folder/'many.html'
    subprocess.run([sys.executable, ROOT/'violinoscope.py', *inputs,
                    '--group-by', 'dataset', '--unit', 'Request', '-o', target],
                   check=True, capture_output=True)
    page = await browser.new_page(viewport=dict(width=320, height=568), has_touch=True,
                                  color_scheme='dark')
    page.on('pageerror', lambda e: errors.append(str(e)))
    await page.goto(target.as_uri())
    await page.wait_for_function('window.TX?.layout?.ready')
    await page.tap('#open-setup')
    await settled(page)
    headings = page.locator('.setup-heading')
    common = row(page, 'Request / Common')
    assert await headings.all_text_contents() == ['D1 +6', 'D2 +6']
    await page.tap('#find-open')
    await page.fill('#find-input','Common')
    await settled(page)
    assert await headings.all_text_contents() == ['D1 +6', 'D2 +6']
    await common.locator('button.setup-cell').first.tap()
    assert await page.text_content('.setup-heading[data-selected]') == 'D1 +6'
    await rename(page, 'Batch')
    await settled(page)
    assert await page.evaluate('Object.keys(TX.alignment.spec)') == [f'D{i}' for i in range(1,15,2)]
    await page.keyboard.press('Control+z')
    await settled(page)
    await headings.first.tap()
    await settled(page)
    assert await headings.all_text_contents() == ['D1','D2','D3']
    for width,height in [(320,568),(375,667),(844,390),(1280,720),(320,568)]:
        await page.set_viewport_size(dict(width=width,height=height))
        await page.wait_for_function("""()=>{
          const box=document.querySelector('#setup-paths');
          const head=document.querySelector('#setup-headings');
          const pager=document.querySelector('#setup-pages');
          const valid=el=>{
            const r=el.getBoundingClientRect();
            return !r.width || (r.x>=0 && r.right<=innerWidth && r.bottom<=innerHeight &&
              document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.closest('button')===el);
          };
          return box.scrollWidth===box.clientWidth &&
            pager.getBoundingClientRect().right<=head.getBoundingClientRect().left+1 &&
            [...document.querySelectorAll('#setup-columns button')].every(valid);
        }""")
    await headings.first.tap()
    assert await page.inner_text('#setup-recording strong') == 'D1'
    await page.tap('#setup-next')
    assert await page.is_hidden('#setup-recording')
    assert await headings.all_text_contents() == ['D4','D5','D6']
    await common.locator('button.setup-cell').nth(1).tap()
    assert await page.text_content('.setup-heading[data-selected]') == 'D5'
    assert await page.inner_text('.setup-where') == 'Common'
    await rename(page, 'Single')
    await settled(page)
    assert await page.evaluate('Object.keys(TX.alignment.spec)') == ['D5']
    await page.tap('#setup-group')
    await settled(page)
    assert await headings.all_text_contents() == ['D1 +5','D2 +6','D5']
    await page.tap('#setup-reset')
    await settled(page)
    assert await headings.all_text_contents() == ['D1 +6','D2 +6']
    await page.close()


async def pending_edits(browser, folder, errors):
    """Controls, exports and other views always see the last complete report."""
    page = await opened(browser, (folder/'report.html').as_uri(), errors)
    await page.click('#open-setup')
    await settled(page)
    # Hold a preparation in flight while the tree remains available for edits.
    async def hold():
        await page.evaluate("""()=>{
          const apply=TX.alignment.apply;
          TX.alignment.apply=async (...args)=>{
            TX.alignment.apply=apply;
            await new Promise(resolve=>window.release=()=>{delete window.release;resolve();});
            return apply(...args);
          };
        }""")

    await hold()
    await label(page, 'Request / Old').click()
    await rename(page, 'Pending')
    await page.wait_for_function('!!window.release')
    assert await page.evaluate("TX.setup.dirty && TX.layout.hasName('Old')")
    await page.click('#setup-stop')
    await page.evaluate('release()')
    await settled(page)
    assert await page.evaluate('!TX.history.next("undo")') and await page.evaluate('!TX.history.next("redo")')
    assert await label(page, 'Request / Old').count() == 1

    # A second edit supersedes an unfinished update. Navigation waits for
    # both the abort and the complete replacement, including the layout.
    await hold()
    await label(page, 'Request / Old').click()
    await rename(page, 'First')
    await page.wait_for_function('!!window.release')
    await label(page, 'Request / First').click()
    await rename(page, 'Second')
    await page.click('[data-tab=violins]')
    assert await page.evaluate("TX.S.view==='setup' && TX.layout.hasName('Old')")
    await page.click('#open-setup')
    await page.evaluate('release()')
    await settled(page)
    assert await page.evaluate("TX.S.view==='setup' && TX.layout.hasName('Second')")
    await hold()
    await page.keyboard.press('Control+z')
    await page.click('[data-tab=violins]')
    await page.wait_for_function('!!window.release')
    assert await page.evaluate("TX.S.view==='setup' && TX.layout.hasName('Second')")
    await page.evaluate('release()')
    await settled(page)
    assert await page.evaluate("TX.S.view==='violins' && TX.layout.hasName('First') && !TX.layout.hasName('Second')")
    await page.click('#open-setup')

    # Simulate a rejected layout. Redo still points at Second.
    await page.evaluate("""()=>{
      const apply=TX.alignment.apply;
      TX.alignment.apply=async()=>{TX.alignment.apply=apply;throw Error('Rejected update');};
    }""")
    await page.click('#setup-reset')
    await settled(page)
    assert 'Rejected update' in await page.inner_text('#toast')
    assert await label(page, 'Request / First').count() == 1
    assert await page.evaluate("TX.layout.hasName('First')")

    # Click download in the same task as the edit, before its debounce.
    async with page.expect_download() as download:
        assert await page.evaluate("""()=>{
          document.body.dispatchEvent(new KeyboardEvent('keydown',{key:'z',ctrlKey:true,shiftKey:true,bubbles:true}));
          document.querySelector('#download').click();
          return TX.setup.dirty;
        }""")
    file = folder/'portable.html'
    await (await download.value).save_as(file)
    await settled(page)
    original = await page.evaluate('JSON.stringify(TX.recordedChunk(0))')
    await page.close()
    saved = await opened(browser, file.as_uri(), errors)
    assert await saved.evaluate("TX.layout.hasName('Second') && !TX.layout.hasName('Old')")
    assert await saved.evaluate('JSON.stringify(TX.recordedChunk(0))') == original
    await saved.click('#open-setup')
    await saved.click('#setup-reset')
    await settled(saved)
    assert await saved.evaluate("TX.layout.hasName('Old') && TX.recordedChunk(0)===TX.chunk(0)")
    await saved.close()


async def slow_tree(browser, folder, errors):
    """Navigate away from a cold preview, retry a failed one and supersede a search."""
    page = await opened(browser, (folder/'report.html').as_uri(), errors)
    await page.evaluate("""()=>{
      const {batch}=TX.tasks, {yieldTask}=TX;
      TX.tasks.batch=steps=>steps.next();
      TX.yieldTask=()=>new Promise(resolve=>window.resume=()=>{
        TX.tasks.batch=batch;TX.yieldTask=yieldTask;delete window.resume;resolve();
      });
      TX.go('setup');
    }""")
    await page.wait_for_function('TX.setup.preparing && !!window.resume')
    await page.click('[data-tab=violins]')
    await page.evaluate('resume()')
    assert await page.evaluate("!TX.setup.preparing && TX.S.view==='violins'")
    await page.evaluate("""()=>{
      const {build}=TX.setupTree;
      TX.setupTree.build=function*(){TX.setupTree.build=build;throw Error('Index unavailable');};
      TX.go('setup');
    }""")
    await page.wait_for_selector('#setup-retry')
    assert 'Index unavailable' in await page.inner_text('#setup-loading')
    assert await page.locator('#setup-columns').evaluate('el=>el.inert')
    await page.click('#setup-retry')
    await settled(page)
    await page.evaluate("""()=>{
      const {visible}=TX.setupTree,{batch}=TX.tasks,{yieldTask}=TX;
      TX.setupTree.visible=function*(...args){
        TX.setupTree.visible=visible;
        yield;
        yield* visible(...args);
      };
      TX.tasks.batch=steps=>{TX.tasks.batch=batch;return steps.next();};
      TX.yieldTask=()=>new Promise(resolve=>{TX.yieldTask=yieldTask;window.resume=resolve;});
    }""")
    await page.keyboard.press('/')
    await page.fill('#find-input','Old')
    await page.wait_for_function('TX.setup.preparing && !!window.resume')
    await page.fill('#find-input','New')
    await page.evaluate('resume()')
    await settled(page)
    assert await page.inner_text('.picked .setup-path-label')=='New'
    assert not await page.locator('#setup-rows').evaluate('el=>el.inert')
    await page.fill('#find-input','"SQL"')
    await page.press('#find-input','Enter')
    assert await page.locator('.picked .setup-path-label').get_attribute('aria-label') == 'Request / Wrapper / Middle / SQL'
    assert await page.locator('.picked .setup-path-label').get_attribute('aria-keyshortcuts') == 'M'
    await page.locator('.picked .setup-fold').click()
    assert await page.locator('.setup-path-label',has_text='Parse').count() == 1
    await page.close()


async def run(engine):
    with tempfile.TemporaryDirectory() as tmp:
        folder = Path(tmp)
        fixture(folder)
        async with async_playwright() as driver:
            browser = await getattr(driver, engine).launch(args=ARGS if engine=='chromium' else [])
            for test in (narrow_screen, pending_edits, slow_tree, compiler_example, checkout_example, edit_cases,
                         rename_cases, transaction, grouped_cases, missing_layout, scale_cases):
                print(test.__name__, flush=True)
                errors = []
                await test(browser, folder, errors)
                assert not errors, errors
            await browser.close()
    print('Shared alignment tree, multi-recording edits, measured comparisons and restoration passed')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--engine', choices=('chromium', 'webkit', 'firefox'), default='chromium')
    asyncio.run(run(parser.parse_args().engine))
