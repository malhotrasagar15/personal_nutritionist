#!/usr/bin/env python3
"""Walk through the app at phone size: python3 tests/e2e.py [screenshot folder]"""
import base64
import json
import sys
import tempfile
import time
from pathlib import Path

from browser import ROOT, Browser, serve

SHOTS = Path(sys.argv[1]) if len(sys.argv) > 1 else None
TMP = Path(tempfile.mkdtemp(prefix='e2e-'))
server, url = serve()
b = Browser()
done = []


def check(name, value=True):
    print('ok  ' if value else 'FAIL', name, flush=True)
    done.append(bool(value))


def shot(name, full=False):
    if SHOTS:
        time.sleep(0.25)
        b.shot(SHOTS / f'{name}.png', full)


def text(sel='#view'):
    return b.js(f'document.querySelector({json.dumps(sel)}).innerText')


def tab(name):
    b.click(f'#tabs [data-v={name}]')


def act(name, value=None, scope=''):
    b.click(f'{scope} [data-act="{name}"]' + (f'[data-v="{value}"]' if value is not None else ''))


def submit(form):
    b.js(f'document.querySelector("#{form}").requestSubmit()')


def choose_file(action, path):
    b.send('Page.setInterceptFileChooserDialog', enabled=True)
    b.events.clear()
    act(action)
    end = time.time() + 10
    while time.time() < end:
        b.js('1')
        for e in b.events:
            if e.get('method') == 'Page.fileChooserOpened':
                b.send('DOM.setFileInputFiles', files=[str(path)], backendNodeId=e['params']['backendNodeId'])
                return
        time.sleep(0.1)
    raise TimeoutError('no file chooser')


def state(expr):
    return b.js('import("./js/store.js").then(m=>m.load()).then(s=>' + expr + ')')


def no_overflow():
    return b.js('document.documentElement.scrollWidth<=innerWidth')


LABEL = r'''(()=>{const c=document.createElement('canvas');c.width=1000;c.height=900;const x=c.getContext('2d');x.fillStyle='#f4f1e8';x.fillRect(0,0,1000,900);x.rotate(0.008);x.fillStyle='#222';x.font='34px Arial';
[['Información nutricional','por 100 g'],['Valor energético','1554 kJ / 370 kcal'],['Grasas','7,0 g'],['de las cuales saturadas','1,3 g'],['Hidratos de carbono','58,7 g'],['de los cuales azúcares','0,7 g'],['Fibra alimentaria','10,0 g'],['Proteínas','13,5 g'],['Sal','0,02 g']].forEach(([a,v],i)=>{x.fillText(a,60,110+i*80);x.fillText(v,600,110+i*80)});return c.toDataURL('image/png').split(',')[1]})()'''

try:
    b.open(f'{url}/docs/index.html')
    b.js('0')
    b.wait('document.querySelector("#setup")')
    shot('01-setup', True)
    check('setup starts empty', b.js('[...document.querySelectorAll("#setup [name=age],#setup [name=weight],#setup [name=height],#setup [name=sex]")].every(e=>!e.value)'))
    b.fill('[name=sex]', 'female')
    b.fill('[name=wellness]', 'men')
    b.fill('[name=age]', 40)
    b.fill('[name=weight]', 62)
    b.fill('[name=height]', 165)
    b.js('document.querySelector("[name=supp][value=d]").click()')
    submit('setup')
    b.wait('document.querySelector("#tabs:not([hidden])")')
    check('missing supplement amounts are requested', 'Vitamin D' in text())

    act('edit-supp')
    b.fill('#iu', 6000)
    check('IU converted', b.js('document.querySelector("[name=n_d]").value') == '150')
    shot('02-supplement')
    submit('supplement')
    tab('week')

    if (ROOT / 'personal/recipe_pack.json').exists():
        tab('recipes')
        choose_file('import-pack', ROOT / 'personal/recipe_pack.json')
        b.wait('document.querySelector("[data-act=use-pack]")')
        check('recipe pack imported', state('s.packRecipes.length') > 100)
        shot('03-recipes')
        tab('week')

    act('page', 'checkin')
    b.fill('[name=minutes]', 90)
    submit('exercise')
    b.wait('document.querySelector("[data-act=del-exercise]")')
    act('skip', '2-lunch')
    shot('04-checkin', True)
    check('check-in fits the screen', no_overflow())
    t0 = time.time()
    act('make-plans')
    b.wait('document.querySelectorAll("[data-act=choose]").length===3')
    check(f'three plans in {time.time() - t0:.1f} s')
    shot('05-options', True)
    check('plans fit the screen', no_overflow())
    missing = state('s.options.flatMap((p,i)=>p.meals.filter(m=>!document.querySelectorAll("#view .card")[i].querySelector(`[data-act=recipe][data-v="${m.id}"]`)).map(m=>m.id))')
    check(f'every meal is listed before choosing {missing}', not missing)
    act('choose', 0)
    b.wait('document.querySelectorAll(".day").length===7')
    check('skipped meal left out', state('!s.plan.meals.some(m=>m.day===2&&m.meal==="lunch")'))
    shot('06-week', True)

    act('coverage')
    b.wait('document.querySelector("#sheet[open] .bar")')
    check('upper limit warning shown', 'above the general upper limit' in text('#sheet'))
    shot('07-coverage')
    act('close-sheet')

    old = state('s.plan.genes.main[0]')
    b.click('.meal:has([data-v="%s"]) [data-act=swap]' % old)
    b.click('#sheet [data-act=do-swap]')
    time.sleep(0.4)
    check('swap changes the dish', state('s.plan.genes.main[0]') != old)
    main = state('s.plan.genes.main[0]')
    act('recipe', main)
    shot('08-recipe')
    check('recipe fits the screen', b.js('document.querySelector("#sheet").scrollWidth<=innerWidth'))
    act('rate', f'5|{main}')
    act('cook', main)
    b.wait('document.querySelector(".cook")')
    shot('09-cook')
    act('cook-end')

    tab('shop')
    shot('10-shop', True)
    first = b.js('document.querySelector("[data-act=tick]").dataset.v')
    act('tick', first)
    second = b.js('[...document.querySelectorAll("[data-act=pantry].link")][1].dataset.v')
    act('pantry', second)
    b.js('navigator.share=async d=>{window.shared=d.text}')
    act('share-list')
    b.wait('window.shared')
    check('shared list is grouped', 'VEGETABLES' in b.js('window.shared'))
    act('share-recipes')
    submit('sharerecipes')
    b.wait('window.shared.includes("1. ")')
    check('recipes shared')

    tab('foods')
    b.fill('#search', 'tofu')
    b.fill('[data-act=foodpref][data-v=tofu]', 'never')
    shot('11-foods')
    check('no wellness section under foods', 'wellness' not in text().lower())
    time.sleep(0.2)
    check('never food saved', state('s.prefs.never.includes("tofu")'))
    b.fill('#search', 'zuchini')
    b.fill('[data-act=foodpref][data-v=courgette]', 'dislikes')
    time.sleep(0.2)
    check('food found by another name and disliked', state('s.prefs.dislikes.includes("courgette")'))
    tab('week')
    b.click('[data-act=swap]')
    b.wait('document.querySelector("#sheet [data-act=do-swap]")')
    check('swap works after excluding a food')
    act('close-sheet')

    tab('foods')
    act('new-product')
    (TMP / 'label.png').write_bytes(base64.b64decode(b.js(LABEL)))
    b.upload('[data-file=label]', TMP / 'label.png')
    t0 = time.time()
    b.wait('/values read|recognised|could not|Could not/.test(document.querySelector("#progress")?.textContent)', 90)
    got = {k: b.js(f'document.querySelector("[name=n_{k}]").value') for k in ('kcal', 'fat', 'sat', 'carbs', 'sugars', 'fibre', 'protein', 'na')}
    want = dict(kcal='370', fat='7', sat='1.3', carbs='58.7', sugars='0.7', fibre='10', protein='13.5', na='8')
    check(f'label read in {time.time() - t0:.1f} s {"" if got == want else got} {b.js("document.querySelector(`#progress`).textContent")}', got == want)
    shot('12-product', True)
    b.fill('[name=name]', 'Sample oats')
    b.fill('[name=based]', 'Rolled oats (unfortified)')
    act('p-allergen', 'gluten')
    b.js('document.querySelector("[name=veg]").checked=true')
    submit('product')
    time.sleep(0.4)
    check('product saved', state('s.customFoods[0]?.basedOn') == 'oats')
    tab('shop')
    check('product replaces the ingredient', 'Sample oats' in text())

    tab('recipes')
    act('page', 'recipeForm')
    b.fill('[name=name]', 'Sample <b>stew</b>')
    b.js('document.querySelector("[name=steps]").value="Chop.\\nCook."')
    b.fill('[data-pick=none]', 'Yellow onion')
    b.fill('#ingamount', '2')
    act('add-ing')
    b.wait('document.querySelector("[data-act=del-ing]")')
    submit('ownrecipe')
    b.wait('document.querySelector("#search")')
    check('own recipe saved with grams', state('s.ownRecipes[0].ing[0][1]') == 300)
    check('names are escaped', b.js('!document.querySelector("#view b b, .item b")') and '<b>stew</b>' in b.js('document.querySelector("[data-v^=o1]").textContent'))

    tab('you')
    shot('13-you', True)
    check('settings fit the screen', no_overflow())
    check('dark by default', b.js('getComputedStyle(document.body).backgroundColor') == 'rgb(17, 18, 21)')
    b.fill('[data-set="settings.theme"]', 'light')
    check('light theme can be chosen', b.js('getComputedStyle(document.body).backgroundColor') == 'rgb(245, 244, 242)')
    shot('14-light')
    b.fill('[data-set="settings.theme"]', 'dark')
    b.fill('[data-set="settings.usePack"], [data-set="settings.people"]', 2)
    b.send('Browser.setDownloadBehavior', behavior='allow', downloadPath=str(TMP))
    act('backup')
    end = time.time() + 10
    while not list(TMP.glob('*backup*.json')) and time.time() < end:
        time.sleep(0.2)
    backup = next(TMP.glob('*backup*.json'))
    before = state('JSON.stringify([s.plan,s.ownRecipes,s.customFoods,s.settings])')
    act('erase')
    b.wait('document.querySelector("#setup")')
    check('erase clears the profile', state('s.profile===null'))
    choose_file('restore', backup)
    b.wait('document.querySelectorAll(".day").length===7')
    time.sleep(0.3)
    check('backup restores everything', state('JSON.stringify([s.plan,s.ownRecipes,s.customFoods,s.settings])') == before)

    b.wait('navigator.serviceWorker.ready.then(()=>true)')
    b.send('Page.reload')
    b.wait('document.querySelectorAll(".day").length===7 && !!navigator.serviceWorker.controller')
    server.shutdown()
    server.server_close()
    b.send('Page.reload')
    b.wait('document.querySelectorAll(".day").length===7')
    check('works offline after reload')
    act('page', 'checkin')
    act('make-plans')
    b.wait('document.querySelectorAll("[data-act=choose]").length===3')
    check('plans offline')
    problems = [p for p in b.problems() if 'ERR_CONNECTION_REFUSED' not in p]
    check(f'no script errors {problems}', not problems)
except Exception:
    print(b.problems(), text()[-300:], b.js("document.querySelector(`#toast`).textContent"))
    raise
finally:
    b.close()
sys.exit(not all(done))
