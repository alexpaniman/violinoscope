"""Replay interrupted zooms, saved presets and random workflows in the offline UI."""
import asyncio
import json
from pathlib import Path
import random
import subprocess
import sys
import tempfile

from playwright.async_api import async_playwright
from browser_check import ARGS

ROOT = Path(__file__).resolve().parents[1]
ROLES = ['left', 'right', 'extra', 'off']
VIEWS = [
    dict(id='both', name='Merged', left=['A'], right=['B'], flameMode='merged'),
    dict(id='compare', name='Compare', left=['A'], right=['B'], flameMode='compare'),
    dict(id='solo', name='B only', left=['B']),
]


def fixture(folder):
    layout = dict(format='violinoscope-layout', version=5, unit='Request',
                  tree=dict(id='Request', span='Request', open=True,
                            children=[dict(id='stage', span='Stage')]))
    (folder/'layout.json').write_text(json.dumps(layout))
    inputs = []
    for group, lengths in [('A', [0, 100, 160]), ('B', [10, 30, 50])]:
        name = f'{group}.json'
        events = []
        for i, duration in enumerate(lengths):
            start = i*200000
            events.append(dict(ph='B', name='Request', tid=i, ts=start))
            if duration:
                events.append(dict(ph='X', name='Stage', tid=i, ts=start+1, dur=duration*100))
            if duration in (10,30,100):
                for j in range(2 if duration==100 else 1):
                    width=duration*(100 if duration==100 else 200)
                    events.append(dict(ph='X',name='Optional',tid=i,ts=start+duration*200+j*width,dur=width))
            events.append(dict(ph='E', tid=i, ts=i*200000+duration*1000))
        (folder/name).write_text(json.dumps(events))
        inputs.append(dict(id=group, path=name))
    report = dict(format='violinoscope-report', version=2, unit='Request', inputs=inputs,
                  layout='layout.json', views=VIEWS)
    (folder/'report.json').write_text(json.dumps(report))
    subprocess.run([sys.executable, str(ROOT/'violinoscope.py'), '--report', str(folder/'report.json'),
                    '-o', str(folder/'test.html')], check=True, capture_output=True)
    return (folder/'test.html').as_uri()


async def preset(page, index):
    await page.locator('#comparison-presets').click()
    await page.locator(f'[data-preset-load="{index}"]').click()
    await page.locator('[data-preset-close]').click()


async def point_layers(page):
    results = await page.evaluate("""async () => {
      const {S,violins}=TX;
      const initial=violins.G.pts;
      S.stat='mean';TX.render();
      const reused=initial===violins.G.pts;
      S.stat='median';S.range=[100,110];TX.render();
      const stale=violins.G;
      const disabled=!stale.pts.length && document.querySelector('#v-dots').hidden;
      // Supersede the first request before a frame, then finish the second
      // synchronously, as exporting the plot does.
      S.range=[10,50];TX.render();
      violins.finishDots();
      const durations=()=>Array.from(violins.G.pts[1].unit,i=>TX.data.units[i].ms);
      const atExport=durations();
      const frame=()=>new Promise(requestAnimationFrame);
      await frame();await frame();await frame();
      const after=durations();
      S.range=null;TX.render();
      for (let i=0;i<60 && document.querySelector('#v-dots').hidden;i++) await frame();
      return {reused,disabled,atExport,after,stale:stale.pts.length,all:durations().sort((a,b)=>a-b)};
    }""")
    assert results == dict(reused=True, disabled=True, atExport=[10, 30, 50], after=[10, 30, 50],
                           stale=0, all=[10, 30, 50, 100, 160]), results
    # A range that changes the measured points must block stale clicks.
    # Canceling a refresh back to a cached key must restore hit testing.
    assert await page.evaluate("""async()=>{
      const {batch}=TX.tasks, resume=TX.yieldTask, waiting=[];
      const view=document.querySelector('#violins'), original=TX.violins.G;
      TX.tasks.batch=()=>({done:false});
      TX.yieldTask=()=>new Promise(resolve=>waiting.push(resolve));
      try {
        TX.setRange([31,105]);
        if (!view.inert || !TX.viewLoader.busy || TX.violins.G!==original) return false;
        TX.setRange(null);
        if (view.inert || TX.viewLoader.busy) return false;
      } finally {
        TX.tasks.batch=batch;TX.yieldTask=resume;
        for (const resolve of waiting) resolve();
        await resume();
      }
      return TX.violins.G.p===original.p && TX.violins.G.pts===original.pts;
    }""")


async def phase_details(page):
    # The missing long request changes Total share only. A recorded zero
    # contributes to both distribution statistics.
    assert await page.evaluate("""()=>{
      const share=(stat,available)=>TX.phaseStats.summarize([0,1,2],'share',stat,
        i=>[5,0,90][i],i=>[10,10,90][i],available);
      const mixed=[true,true,false];
      return share('mean',mixed).value===.25 && share('median',mixed).value===.25 &&
        share('total',mixed).value===5/110 && share('total',mixed).count===2 &&
        share('median',[true,false,false]).value===.5 &&
        Number.isNaN(share('total',[false,false,false]).value);
    }""")
    observed=await page.evaluate("""()=>{
      const {S,layout}=TX;
      const [id]=layout.add(['~pick:Optional']);
      TX.openCard(id,{left:150});
      const card=document.querySelector('#card-pop');
      const summary=()=>({
        totals:[...card.querySelectorAll('.totals tbody tr')].map(e=>[e.title,...[...e.cells].map(c=>c.innerText)]),
        made:!!card.querySelector('.made'),
        dots:[...card.querySelectorAll('.card-chart')].map(chart=>
          [...chart.querySelectorAll('path[stroke-linecap]')].reduce((n,p)=>n+p.getAttribute('d').split('M').length-1,0)),
      });
      const filled=summary(), sides=S.side;
      S.side={A:'extra',B:'extra'}; TX.render();
      const other=summary();
      S.side=sides;TX.panel.closeCard();layout.undo();
      return {filled,other};
    }""")
    expected=dict(totals=[['A · 1 of 3 observed','20 ms','7.7%','2','10 ms'],['B · 2 of 3 observed','8.0 ms','8.9%','2','4.0 ms']],
                  made=False,dots=[3,3])
    assert observed==dict(filled=expected,other=expected),observed
    # A name click waits briefly for a second click to rename. Navigating
    # or pressing Escape during that wait must also dismiss the future card.
    await page.evaluate("""()=>{
      window.clickName=()=>document.querySelector('#v-over [data-col="1"]').dispatchEvent(
        new MouseEvent('click',{bubbles:true,detail:1}));
      clickName();
    }""")
    await page.locator('#card-pop').wait_for(state='visible')
    await page.keyboard.press('Escape')
    for action in ("TX.go('setup')", "document.body.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))"):
        await page.evaluate('()=>{clickName();'+action+'}')
        await page.wait_for_timeout(300)
        assert await page.is_hidden('#card-pop'),action
        await page.evaluate("TX.go('violins')")


async def transitions(page):
    # Selecting dots and opening a merged profile must not build the
    # Timeline's clock or lane geometry. Keep both jumps for later.
    state = await page.evaluate("""() => {
      const fold=TX.timeFold, depth=TX.mainDepthOf;
      let clocks=0,lanes=0;
      TX.timeFold=units=>{clocks++;return fold(units)};
      TX.mainDepthOf=unit=>{lanes++;return depth(unit)};
      const first=TX.data.units.findIndex(u=>u.ms===100);
      const last=TX.data.units.findIndex(u=>u.ms===160);
      TX.select(first);TX.select(last);
      TX.go('profile','flame');
      const unit=TX.flame.profileModel().unit;
      TX.flame.setHeavyWindow(.1,.5,false);
      TX.mainDepthOf=depth;TX.timeFold=fold;
      TX.go('timeline','chart');
      const selected=TX.nav.win().slice(), back=TX.nav.back();
      return {clocks,lanes,first,last,unit,selected,back};
    }""")
    assert state['clocks'] == state['lanes'] == 0 and state['unit'] == state['last'], state
    lo, hi = state['selected']
    assert 160 <= hi-lo <= 175 and state['back'], state
    await page.wait_for_function('TX.nav.win()[1]-TX.nav.win()[0] < 110')
    await page.click('[data-tab=profile]')
    assert await page.evaluate('TX.flame.heavyWindow()') == [.1,.5]
    await page.evaluate('TX.select(null)')
    await preset(page, 1)
    assert await page.locator('[data-prof=compare]').get_attribute('aria-pressed') == 'true'
    await page.click('[data-prof=flame]')
    assert await page.locator('#dataset-preset-name').inner_text() == 'Merged'
    await page.click('[data-prof=compare]')
    assert await page.locator('#dataset-preset-name').inner_text() == 'Compare'
    await preset(page, 0)
    assert await page.locator('[data-prof=flame]').get_attribute('aria-pressed') == 'true'
    await page.click('[data-tab=timeline]')
    # Trigger both events in one frame so the result does not depend on host speed.
    await page.evaluate("""() => {
      const end=TX.nav.model().dMax;
      TX.nav.set(end-2,end-1,{animate:true});
      TX.report.select('solo');
      window.newWindow=TX.nav.win().slice();
    }""")
    # The transition takes 220 ms. Wait until a pending animation could have finished.
    await page.wait_for_timeout(350)
    assert await page.evaluate('TX.nav.win().every((n,i)=>n===newWindow[i])'), 'Stale zoom'
    await preset(page, 0)
    await page.evaluate("""() => {
      TX.select(TX.data.units.findIndex(u=>u.ms===0), {keepWindow:true});
      TX.nav.arrange(TX.S.timeline==='wall'?'unit':'wall');
    }""")
    lo, hi = await page.evaluate('TX.nav.win()')
    assert lo < hi, ('Empty window on a zero-duration selection', lo, hi)
    await page.evaluate('TX.select(null)')

    await page.evaluate('TX.setRange([9.9998,9.9999])')
    assert await page.evaluate('TX.allInView().length') == 0
    await page.evaluate('TX.setRange([0,0])')
    assert await page.evaluate('TX.allInView().map(i=>TX.data.units[i].ms)') == [0]
    saved = await page.evaluate('TX.layoutFiles.encode(TX.layouts.current())')
    assert saved['view']['range'] == [0,0]
    await page.evaluate('TX.setRange(null);TX.select(TX.data.units.findIndex(u=>u.ms===160),{keepWindow:true})')
    await page.evaluate('doc=>TX.layouts.importText(JSON.stringify(doc))', saved)
    assert await page.evaluate('TX.S.sel') is None
    await page.evaluate('TX.setRange(null)')


async def random_workflow(page, seed, steps=60):
    rng = random.Random(seed)
    await preset(page, 0)
    await page.click('[data-tab=violins]')
    roles = dict(A='left', B='right')
    tab = 'violins'
    for step in range(steps):
        action = rng.choice(['tab', 'mode', 'role', 'resize', 'preset', 'search'])
        try:
            if action == 'tab':
                tab = rng.choice(['violins','timeline','spans','profile'])
                await page.click(f'[data-tab={tab}]')
            elif action == 'role':
                group, role = rng.choice(list(roles)), rng.choice(ROLES)
                await page.click('#comparison-presets')
                radio = page.get_by_role('radiogroup', name=group, exact=True).locator(f'input[value={role}]')
                await radio.check()
                await radio.press('Escape')
                roles[group] = role
            elif action == 'preset':
                index = rng.randrange(len(VIEWS))
                await preset(page, index)
                roles = dict(A='off', B='left') if index==2 else dict(A='left', B='right')
            elif action == 'resize':
                await page.set_viewport_size(dict(width=rng.choice([390,768,1440]), height=780))
            elif action == 'search':
                if tab == 'violins':
                    await page.click('[data-phase-view=table]')
                await page.click('#find-open')
                field = page.locator('#find-input')
                await field.fill(rng.choice(['Stage','unknown','']))
                await field.press('Escape')
            else:
                selectors = dict(violins='[data-phase-view]', timeline='[data-tl]',
                                 spans='[data-tree]', profile='[data-prof]')
                controls = page.locator(selectors[tab]+':visible:enabled')
                await controls.nth(rng.randrange(await controls.count())).click()
            state = await page.evaluate("""() => ({
              roles:TX.S.side, tab:document.querySelector('#views [aria-pressed=true]').dataset.tab,
              panels:[...document.querySelectorAll('.view')].filter(e=>!e.hidden).map(e=>e.id),
              panel:TX.S.view, active:document.querySelectorAll('#active-datasets .active-dataset').length,
              units:TX.allInView().length, win:TX.nav.win()
            })""")
            assert state['tab']==tab and state['roles']==roles and state['panels']==[state['panel']], state
            count = sum(r!='off' for r in roles.values())
            assert state['active']==count and state['units']==3*count, state
            assert state['win'][0]<state['win'][1], state
        except Exception as error:
            raise AssertionError(f'Seed {seed}, step {step}, action {action}, tab {tab}') from error


async def wide_phases(page):
    """Keep the viewport covered after arbitrary horizontal jumps."""
    await page.set_viewport_size(dict(width=1250, height=830))
    await page.reload()
    await page.wait_for_function('window.TX?.layout?.ready && TX.violins.G')
    await page.evaluate("TX.layout.add(Array(270).fill('~pick:Stage'),TX.ROOT2)")
    await page.wait_for_function('TX.violins.G.n>270 && TX.violins.G.pts.length===TX.violins.G.n')
    # The first label is constrained by the left edge. A later one has
    # enough space to distinguish the two operations without a tooltip.
    label = 'Validate incoming delivery addresses'
    await page.evaluate("""label=>{
      TX.layout.rename('stage', label + ' and phone numbers');
      TX.layout.rename(TX.violins.G.p.cols[5].id, label);
    }""", label)
    await page.wait_for_function('!TX.viewLoader.busy && TX.violins.G.layoutVersion===TX.layout.version')
    early = page.locator('#v-over [data-col="1"] text[text-anchor=end]')
    assert (await early.bounding_box())['x'] >= 0
    assert await page.locator('#v-over [data-col="5"] text[text-anchor=end]').text_content() == label
    await page.evaluate("""()=>{
      const cols=TX.violins.G.p.cols;
      TX.edit.highlight([cols.at(-1).id],true);
    }""")
    for position in (0, .45, .8, .15, 1):
        state=await page.evaluate("""async ratio=>{
          const el=document.querySelector('#v-scroll');
          el.scrollLeft=ratio*(el.scrollWidth-el.clientWidth);
          await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
          const box=document.querySelector('#v-over').viewBox.baseVal, g=TX.violins.G;
          const mounted=new Set([...document.querySelectorAll('#v-over [data-col]')].map(e=>Number(e.dataset.col)));
          const missing=g.lens.filter((length,i)=>g.xOf(i)+20>=box.x &&
            g.xOf(i)-length<=box.x+box.width && !mounted.has(i));
          return {count:mounted.size,missing,start:box.x,end:box.x+box.width,last:g.n-1};
        }""",position)
        assert 0<state['count']<100 and not state['missing'],state
        assert (state['start']>0)==(position>0),state
    last=page.locator(f'#v-over [data-col="{state["last"]}"]')
    assert await last.locator('.transfer-direction').text_content()=='←'
    await last.click()
    await page.locator('#card-pop').wait_for(state='visible')
    assert await page.evaluate('TX.S.card===TX.violins.G.p.cols.at(-1).id')


async def main():
    with tempfile.TemporaryDirectory() as tmp:
        url = fixture(Path(tmp))
        async with async_playwright() as pw:
            browser = await pw.chromium.launch(args=ARGS)
            page = await browser.new_page()
            page.set_default_timeout(4000)
            errors = []
            page.on('pageerror', lambda e: errors.append(str(e)))
            await page.goto(url)
            await page.wait_for_function('window.TX?.violins?.G && TX.layout.ready')
            await point_layers(page)
            await phase_details(page)
            await transitions(page)
            for seed in range(6):
                await random_workflow(page, seed)
            await wide_phases(page)
            assert not errors, errors
            await browser.close()
    print('Preset, interrupted zoom, zero-duration selection and 360 seeded UI actions passed')


if __name__ == '__main__':
    asyncio.run(main())
