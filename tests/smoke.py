# タクシーシミュレーター：地図を模擬して、ブラウザで主要な操作を通すテスト（Playwright と Chrome が必要）
import json, sys, os, threading, http.server, functools, time
from playwright.sync_api import sync_playwright
import time as _t
_o = 12 - _t.gmtime().tm_hour; _o = _o + 24 if _o < -12 else _o
DAY_TZ = 'Etc/GMT' + ('' if _o == 0 else ('-' if _o > 0 else '+') + str(abs(_o)))   # テストを夜に動かしても深夜割増がかからないよう、いつも正午ごろになる時刻帯

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = 8765
srv = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(http.server.SimpleHTTPRequestHandler, directory=ROOT))
threading.Thread(target=srv.serve_forever, daemon=True).start()
URL = f'http://127.0.0.1:{PORT}/'


def enc(pts):  # Google のポリライン形式
    out = ''; pl = pg = 0
    for la, ln in pts:
        for v, p in ((round(la * 1e5), pl), (round(ln * 1e5), pg)):
            d = v - p; d = ~(d << 1) if d < 0 else d << 1
            while d >= 0x20: out += chr((0x20 | (d & 0x1f)) + 63); d >>= 5
            out += chr(d + 63)
        pl, pg = round(la * 1e5), round(ln * 1e5)
    return out


START = (34.6975, 135.4868)
PER_DEG = 91522.0                                   # 緯度 34.7° での経度 1° ぶんの距離（m）
east = lambda m: {'lat': START[0], 'lng': START[1] + m / PER_DEG}
path = [(34.6975, 135.4868 + i * 0.0011) for i in range(11)] + [(34.6975 + i * 0.0009, 135.4978) for i in range(1, 11)]
routes = {"routes": [{"duration": "600s", "distanceMeters": 2000, "description": "国道2号", "polyline": {"encodedPolyline": enc(path)},
          "legs": [{"steps": [{"distanceMeters": 1000, "navigationInstruction": {"maneuver": "DEPART", "instructions": "東に進む"}},
                              {"distanceMeters": 1000, "navigationInstruction": {"maneuver": "TURN_LEFT", "instructions": "左折して なにわ筋 に入る"}}]}]}]}
errors, requests = [], []

with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    ctx = b.new_context(timezone_id=DAY_TZ, viewport={'width': 390, 'height': 844}, geolocation={'latitude': START[0], 'longitude': START[1], 'accuracy': 8}, permissions=['geolocation'], locale='ja-JP')
    fbs = []   # 有料版の案内で送られる記録（本物のサーバーには送らない）
    ctx.route('**/rest/v1/feedback', lambda r: (fbs.append(json.loads(r.request.post_data)), r.fulfill(status=201, body='')))
    pg = ctx.new_page()
    pg.on('pageerror', lambda e: errors.append('pageerror: ' + str(e)))
    pg.on('console', lambda m: errors.append('console: ' + m.text) if m.type == 'error' else None)
    pg.on('request', lambda r: requests.append(r.url))
    st = lambda: pg.evaluate('({meter: __app.state.meter, total: __app.state.total, eff: __app.state.fare.eff, dist: __app.state.fare.dist, slow: __app.state.fare.slowSec, pickup: __app.state.fare.pickup, trip: !!__app.state.trip})')
    panel = lambda: [pg.inner_text(s) for s in ('#fState', '#fAmount')] + [pg.locator('#fPick').is_visible()]
    press = lambda m: pg.click(f'#meter [data-m={m}]')

    box = lambda sel: pg.locator(sel).bounding_box()

    def no_overlap(sels):
        bs = [(s, box(s)) for s in sels if pg.locator(s).is_visible()]
        for i in range(len(bs)):
            for j in range(i + 1, len(bs)):
                (sa, A), (sb, B) = bs[i], bs[j]
                assert A['x'] + A['width'] <= B['x'] or B['x'] + B['width'] <= A['x'] or A['y'] + A['height'] <= B['y'] or B['y'] + B['height'] <= A['y'], ('重なり', sa, A, sb, B)
        return len(bs)
    def no_overlap_page(page, sels):
        bs = [(s, page.locator(s).bounding_box()) for s in sels if page.locator(s).is_visible()]
        for i in range(len(bs)):
            for j in range(i + 1, len(bs)):
                (sa, A), (sb, B) = bs[i], bs[j]
                assert A['x'] + A['width'] <= B['x'] or B['x'] + B['width'] <= A['x'] or A['y'] + A['height'] <= B['y'] or B['y'] + B['height'] <= A['y'], ('重なり', sa, A, sb, B)
        return len(bs)

    def drive(meters, x0=0):  # 時速 36km（10m/秒）で東へ走る。時刻は 1 秒ずつ先へ進める
        pg.evaluate('''([x0, meters, per, lat, lng]) => { const t0 = Math.max(Date.now(), __app.state.fare.lastT || 0);
            for (let s = 1; s <= meters / 10; s++) __app.onPos({ lat, lng: lng + (x0 + s * 10) / per, acc: 5, spd: 10, hdg: 90, t: t0 + s * 1000 }); }''', [x0, meters, PER_DEG, START[0], START[1]])
        return x0 + meters

    # 1) キー未設定 → 初期設定画面
    pg.goto(URL); pg.wait_for_selector('#sKey'); print('setup dialog OK')
    # 2) 地図スタブで起動。削除した機能の部品が無いこと
    pg.add_init_script(path=os.path.join(ROOT, 'tests', 'stub.js'))
    prefs = []   # ルート検索の種類（渋滞を考慮する検索は料金が高い）
    pg.route('https://routes.googleapis.com/**', lambda r: (prefs.append(json.loads(r.request.post_data)['routingPreference']), r.fulfill(status=200, content_type='application/json', body=json.dumps(routes))))
    pg.goto(URL); pg.wait_for_function('window.__map && window.__app.state.me')
    for sel in ('#btnS', '#btnPlate', '.private', '#chkPrivate', '.dot.vip', '.dot.ng', '#btnExplore'):
        assert pg.locator(sel).count() == 0, sel
    assert pg.evaluate('__app.edition') == 'free' and not pg.locator('#legend').is_visible()   # 無料版：統計オーバーレイは出ない
    assert panel() == ['空車', '¥0', False], panel(); print('boot OK', panel())

    # 3) 迎車 → 実車 → 走行 → 支払 → 実車（再開）→ 空車   ＝アプリ配車
    press('pay'); pg.wait_for_timeout(150); assert st()['meter'] == 'vacant'                       # 空車中の支払は無効
    press('pickup'); pg.wait_for_function("__app.state.meter==='pickup'"); assert panel() == ['迎車', '¥400', True], panel()
    press('pickup'); pg.wait_for_timeout(150); assert st()['total'] == 400                        # 迎車料金は重ねて加算しない
    press('occupied'); pg.wait_for_function("__app.state.meter==='occupied'"); assert panel() == ['実車', '¥1,000', True], panel()
    x = drive(1190); assert st()['total'] == 1000, st()                                           # 1.2km までは初乗り
    x = drive(30, x); assert st()['total'] == 1100, st()                                          # 1.2km を超えたら +100
    x = drive(231, x); assert st()['total'] == 1200, st()                                         # 231m ごとに +100
    assert pg.inner_text('#fAmount') == '¥1,200' and pg.inner_text('#fDist') in ('1.4km', '1.5km'), (pg.inner_text('#fAmount'), pg.inner_text('#fDist'))
    press('pay'); pg.wait_for_function("__app.state.meter==='pay'"); assert panel() == ['合計', '¥1,200', True] and '迎車 ¥400' in pg.inner_text('#fNote'), (panel(), pg.inner_text('#fNote'))
    pg.screenshot(path='/tmp/sim_pay.png')
    pg.wait_for_timeout(3500); assert st()['total'] == 1200                                       # 支払中は時間がたっても加算しない
    press('pickup'); pg.wait_for_timeout(150); assert st()['meter'] == 'pay' and st()['total'] == 1200   # 支払後の迎車は何も起こらない
    pg.reload(); pg.wait_for_function("window.__map && __app.state.meter==='pay'"); assert st()['total'] == 1200 and st()['trip']   # 再読み込みしても残る
    press('occupied'); pg.wait_for_function("__app.state.meter==='occupied'"); assert st()['total'] == 1200   # 止めた料金から再開
    x = drive(462, x); assert st()['total'] == 1400, st()
    press('pickup'); pg.wait_for_timeout(150); assert st()['total'] == 1400 and st()['meter'] == 'occupied'   # 実車中の迎車も二重加算しない
    press('vacant'); pg.wait_for_function("__app.state.meter==='vacant'"); assert panel() == ['空車', '¥0', False] and not st()['trip'] and not st()['pickup'], panel()
    print('app-dispatch ride OK')

    # 4) 実車 → 迎車（順番が逆でも可）
    press('occupied'); pg.wait_for_function("__app.state.meter==='occupied'"); assert st()['total'] == 600
    press('pickup'); pg.wait_for_function('__app.state.fare.pickup'); assert st()['meter'] == 'occupied' and st()['total'] == 1000
    press('vacant'); pg.wait_for_function("__app.state.meter==='vacant'")
    # 5) 実車 → 支払 → 空車   ＝手上げ。停車中は時間で加算される
    press('occupied'); pg.wait_for_function("__app.state.meter==='occupied'")
    pg.wait_for_timeout(4500); s = st(); assert 3 <= s['slow'] <= 6 and s['dist'] == 0 and s['total'] == 600, s; print('slow time accrues:', round(s['slow'], 1), 's')
    drive(500); pg.reload(); pg.wait_for_function("window.__map && __app.state.meter==='occupied'"); assert st()['total'] == 600 and st()['trip']   # 実車中の再読み込み
    press('pay'); pg.wait_for_function("__app.state.meter==='pay'"); press('vacant'); pg.wait_for_function("__app.state.meter==='vacant'"); pg.wait_for_timeout(300)
    assert pg.evaluate('window.__geo||0') == 0, '乗車・降車の時点では住所を問い合わせない'
    # 6) 乗車記録：料金と乗車区分が残る
    pg.click('#btnMenu'); pg.click('#sheet [data-a=trips]'); pg.wait_for_selector('#sheet [data-a=open]'); lst = pg.inner_text('#sheet .list'); print('trips:', ' / '.join(l for l in lst.split('\n') if '¥' in l))
    assert lst.count('¥') == 3 and '¥1,400' in lst and '¥1,000' in lst and '¥600' in lst, lst
    pg.locator('#sheet [data-a=open]').last.click(); pg.wait_for_selector('#sheet .list'); pg.wait_for_function("document.querySelector('#adE')?.textContent.includes('福島')"); assert pg.evaluate('window.__geo') == 2   # 開いた 1 件の乗車地・降車地だけ取得
    d = pg.inner_text('#sheet'); assert '¥1,400' in d and 'アプリ配車' in d and '迎車 ¥400' in d, d
    pg.click('#sheet [data-a=x]'); pg.click('#btnMenu'); pg.click('#sheet [data-a=trips]'); pg.locator('#sheet [data-a=open]').first.click(); pg.wait_for_selector('#sheet .list'); assert '手上げ' in pg.inner_text('#sheet')
    pg.screenshot(path='/tmp/sim_trip.png'); pg.click('#sheet [data-a=x]')

    # 7) 無料版：地図をタップしても配車記録は登録できず、メニューにドライバー向けの項目が無い
    pg.evaluate('window.__map.h.click({latLng:new google.maps.LatLng(34.7025,135.4959)})'); pg.wait_for_timeout(200)
    assert pg.locator('#pinBar').is_hidden()                                                        # 無料版では、地図をタップしても地点の操作は出ない
    pg.click('#btnMenu'); items = [e.get_attribute('data-a') for e in pg.locator('#sheet .menu [data-a]').element_handles()]; print('free menu:', items)
    assert items == ['trips', 'traffic', 'fare', 'pro', 'set'], items; pg.click('#sheet [data-a=x]')
    # 7.1) 無料版では検索・ルート・ナビの代わりに有料版の案内が出て、押された機能と答えだけが記録される
    fbs.clear(); assert pg.get_attribute('#q', 'readonly') is not None and not pg.locator('#btnTwo').is_visible()
    pg.click('#q'); pg.wait_for_selector('#dialogBox #upWant'); assert '準備中' in pg.inner_text('#dialogBox h2') and '月額 700 円' in pg.inner_text('#dialogBox') and pg.locator('#results').is_hidden(); pg.screenshot(path='/tmp/sim_upsell.png')
    pg.click('#upWant [data-w=nav]'); pg.click('#dialogBox [data-a=want]'); pg.wait_for_function("document.querySelector('#dialog').hidden"); pg.wait_for_timeout(300)
    assert [(f['kind'], f['feature'], f['choice'], f['edition']) for f in fbs] == [('open', 'search', '', 'free'), ('want', 'search', 'nav', 'free')], fbs
    assert len(fbs[0]['device']) == 16 and fbs[0]['device'] == fbs[1]['device'] and set(fbs[0]) == {'device', 'kind', 'feature', 'choice', 'edition'}   # 名前・位置は送らない
    m0 = pg.evaluate('({lat:__app.state.me.lat,lng:__app.state.me.lng})'); pg.evaluate('p=>{__map.h.dragstart();__map.setCenter(p)}', {'lat': m0['lat'] + 0.01, 'lng': m0['lng']})
    assert pg.inner_text('#crossDist') == '1.1km'; pg.click('#cross'); assert pg.locator('#crossMenu [data-c=route]').is_visible() and pg.locator('#crossMenu [data-c=back]').is_visible() and not pg.locator('#crossMenu [data-c=info]').is_visible() and not pg.locator('#crossMenu [data-c=near]').is_visible()
    pg.click('#crossMenu [data-c=route]'); pg.wait_for_selector('#dialogBox #upWant'); pg.click('#dialogBox [data-a=no]'); pg.wait_for_timeout(300); assert [(f['kind'], f['feature']) for f in fbs[2:]] == [('open', 'route'), ('no', 'route')], fbs
    pg.evaluate("__app.previewRoute({lat:34.7,lng:135.5},'x')"); pg.wait_for_selector('#dialogBox #upWant'); assert pg.locator('#sheet').is_hidden(); pg.click('#dialogBox [data-a=no]')
    pg.click('#btnMenu'); pg.click('#sheet [data-a=pro]'); pg.wait_for_selector('#dialogBox #upWant'); pg.click('#dialogBox [data-a=no]')
    pg.click('#btnMenu'); pg.click('#sheet [data-a=set]'); assert pg.locator('#dialogBox [data-k=voice]').count() == 0; pg.click('#dialogBox [data-a=close]')
    assert not any('routes.googleapis.com' in u or 'geocode' in u for u in requests); pg.click('#btnFollow'); print('free upsell OK', len(fbs))
    # ここから検索・ナビの確認は有料版で行う
    pro_from = len(requests); pg.goto(URL + '?edition=pro'); pg.wait_for_function('window.__map && window.__app.state.me'); assert pg.evaluate('__app.edition') == 'pro'
    # 7.5) 地図を動かすと中央に十字が出て、現在地からの距離が分かる。十字からそのままルート検索できる
    if 'on' not in pg.get_attribute('#btnFollow', 'class').split(): pg.click('#btnFollow')
    assert not pg.locator('#cross').is_visible()                                                    # 現在地を追いかけている間は出ない
    m0 = pg.evaluate('({lat:__app.state.me.lat,lng:__app.state.me.lng})')
    pg.evaluate('p=>{__map.h.dragstart();__map.setCenter(p)}', {'lat': m0['lat'] + 0.01, 'lng': m0['lng']})
    assert pg.locator('#cross').is_visible() and pg.inner_text('#crossDist') == '1.1km', pg.inner_text('#crossDist')
    pg.evaluate('p=>__map.setCenter(p)', {'lat': m0['lat'] + 0.0002, 'lng': m0['lng']}); assert pg.inner_text('#crossDist') == '22m', pg.inner_text('#crossDist')
    ln = pg.evaluate("(()=>{const l=document.querySelector('#crossLine line'),g=k=>+l.getAttribute(k);return {show:getComputedStyle(document.querySelector('#crossLine')).display!=='none',x1:g('x1'),y1:g('y1'),x2:g('x2'),y2:g('y2'),w:innerWidth,h:innerHeight,z:__map.getZoom()}})()")
    px = 0.0002 * 111320 / (156543.03392 * __import__('math').cos(m0['lat'] * 3.14159265 / 180) / 2 ** ln['z'])   # 22m が画面上で何ピクセルか
    assert ln['show'] and abs(ln['x1'] - ln['w'] / 2) < 1 and abs(ln['y1'] - ln['h'] / 2) < 1 and abs(ln['x2'] - ln['x1']) < 1 and abs((ln['y2'] - ln['y1']) - px) < max(2, px * .02), (ln, px)   # 画面中央から、真南にある現在地の位置まで
    assert pg.evaluate("__ov.filter(o=>o.o.strokeColor==='#e53935'&&o.o.zIndex===3&&o.map).length") == 0   # 現在地と十字を結ぶ線
    assert no_overlap(['#cross', '#dock', '.search', '#btnMenu', '#btnFollow', '.zoom']) == 6
    pg.click('#cross'); assert pg.locator('#crossMenu [data-c=route]').is_visible(); pg.screenshot(path='/tmp/sim_cross.png')
    pg.click('#crossMenu [data-c=info]'); pg.wait_for_selector('#pinBar:not([hidden])'); assert not pg.locator('#cross').is_visible(); pg.click('#pinBar [data-a=x]')
    pg.evaluate('p=>__map.setCenter(p)', {'lat': m0['lat'] + 0.01, 'lng': m0['lng']}); pg.click('#cross'); pg.click('#crossMenu [data-c=route]')
    pg.wait_for_selector('#sheet [data-a=go]'); assert not pg.locator('#cross').is_visible() and pg.locator('#sheet .alts .alt').count() >= 1; pg.screenshot(path='/tmp/sim_route.png')
    pg.click('#sheet [data-a=x]'); assert pg.locator('#cross').is_visible()
    pg.click('#cross'); pg.click('#crossMenu [data-c=back]'); assert not pg.locator('#cross').is_visible()
    assert pg.evaluate("getComputedStyle(document.querySelector('#crossLine')).display") == 'none'
    # 7.6) 検索欄を空でタップすると、周辺検索とお気に入りが出る
    pg.once('dialog', lambda d: d.accept('いつもの駐車場'))
    pg.focus('#q'); pg.wait_for_selector('#results .near'); assert pg.locator('#results .near [data-n]').count() == 6 and 'お気に入りはまだありません' in pg.inner_text('#results'); pg.screenshot(path='/tmp/sim_quick.png')
    pg.click('#results [data-n=parking]'); pg.wait_for_selector('#results [data-i]'); nr = pg.evaluate('window.__near')
    assert nr['includedPrimaryTypes'] == ['parking'] and nr['locationRestriction']['radius'] == 2000 and abs(nr['locationRestriction']['center']['lat'] - m0['lat']) < 1e-6   # 追跡中は現在地のまわりを探す
    rows = pg.locator('#results [data-i]').all_inner_texts(); assert '近い駐車場' in rows[0] and '111m' in rows[0] and '遠い駐車場' in rows[1], rows                      # 近い順に並び、距離が出る
    pg.locator('#results [data-i]').first.click(); pg.wait_for_selector('#pinBar:not([hidden])'); assert '近い駐車場' in pg.inner_text('#pinBar') and '☆ お気に入り' in pg.inner_text('#pinBar')
    pg.click('#pinBar [data-a=fav]'); pg.wait_for_function("document.querySelector('#pinBar').innerText.includes('★ 登録済み')"); pg.click('#pinBar [data-a=x]')
    pg.evaluate("document.querySelector('#q').blur()"); pg.focus('#q'); pg.wait_for_selector('#results .favrow'); assert 'いつもの駐車場' in pg.inner_text('#results .favrow') and 'お気に入りはまだ' not in pg.inner_text('#results')
    pg.click('#results [data-f="0"]'); pg.wait_for_selector('#sheet [data-a=go]'); assert 'いつもの駐車場' in pg.inner_text('#sheet h2') and pg.locator('#results').is_hidden(); pg.click('#sheet [data-a=x]')   # お気に入りは選ぶとすぐルートが出る
    pg.reload(); pg.wait_for_function('window.__map && __app.state.me'); pg.focus('#q'); pg.wait_for_selector('#results .favrow'); pg.click('#results [data-fx="0"]'); pg.wait_for_function("document.querySelector('#results').innerText.includes('お気に入りはまだありません')")
    pg.evaluate('p=>{__map.h.dragstart();__map.setCenter(p)}', {'lat': m0['lat'] + 0.02, 'lng': m0['lng']}); assert pg.locator('#results').is_hidden()
    pg.click('#cross'); assert pg.locator('#crossDist').evaluate("e=>getComputedStyle(e).visibility") == 'hidden'; pg.screenshot(path='/tmp/sim_cross4.png'); pg.click('#crossMenu [data-c=near]'); pg.wait_for_selector('#results .near')
    pg.click('#results [data-n=gas_station]'); pg.wait_for_selector('#results [data-i]'); assert abs(pg.evaluate('window.__near.locationRestriction.center.lat') - m0['lat'] - 0.02) < 1e-6   # 地図を動かしているときは画面の中央のまわり
    pg.locator('#results [data-i]').first.click(); pg.wait_for_selector('#pinBar:not([hidden])'); pg.click('#pinBar [data-a=x]'); pg.click('#btnFollow'); print('favorites / nearby OK')
    # 8) 検索 → ルート → ナビ（ナビ中も料金とボタンが見える）
    pg.fill('#q', '大阪駅'); pg.press('#q', 'Enter'); pg.wait_for_selector('#results [data-i]'); pg.click('#results [data-i="0"]')
    pg.wait_for_selector('#pinBar:not([hidden])'); pg.click('#pinBar [data-a=nav]'); pg.wait_for_selector('#sheet [data-a=go]'); pg.click('#sheet [data-a=go]'); pg.wait_for_function('!!window.__app.state.nav')
    assert prefs and set(prefs) == {'TRAFFIC_AWARE'}, prefs                                          # 行き先を決めるときの検索は渋滞を考慮する
    pg.evaluate('p=>__app.onPos(p)', {'lat': 34.6975, 'lng': 135.4868 + 0.0011 * 8, 'acc': 8, 'spd': 11, 'hdg': 90, 't': 0})
    assert pg.inner_text('#navArrow') == '↰' and pg.locator('#fare').is_visible() and pg.locator('#meter').is_visible() and not pg.locator('.search').is_visible()
    assert no_overlap(['#dock', '.navbottom', '.navtop', '#navSpeed', '.navside']) == 5
    press('occupied'); pg.wait_for_function("__app.state.meter==='occupied'"); pg.screenshot(path='/tmp/sim_nav.png'); press('vacant'); pg.wait_for_function("__app.state.meter==='vacant'")
    pg.click('#navEnd')
    # 9) メニューの各画面
    for a in ('traffic', 'fare', 'set'):
        pg.click('#btnMenu'); pg.click(f'#sheet [data-a={a}]'); pg.wait_for_timeout(250)
        if a == 'fare': assert '1.2km まで ¥600' in pg.inner_text('#dialogBox') and '231m ごとに ¥100' in pg.inner_text('#dialogBox') and '1分25秒' in pg.inner_text('#dialogBox'); pg.click('#dialogBox [data-a=close]')
        if a == 'set': assert pg.locator('#dialogBox [data-k=icEdit]').count() == 1 and pg.locator('#dialogBox [data-k=voice]').count() == 1; pg.click('#dialogBox [data-a=close]')
    pro_to = len(requests); pg.goto(URL + '?edition=free'); pg.wait_for_function('window.__map && window.__app.state.me'); assert pg.evaluate('__app.edition') == 'free'   # 画面の配置は無料版で確かめる

    # 10) 画面の配置：部品どうしが重ならない（スマホ縦向き、タブレット横向き）
    parts = ['[data-m=vacant]', '[data-m=occupied]', '[data-m=pay]', '[data-m=pickup]', '#btnFollow', '.zoom', '.search', '#btnMenu', '#fare']
    for W, H in ((390, 844), (375, 667), (360, 640), (430, 932)):
        pg.set_viewport_size({'width': W, 'height': H}); pg.wait_for_timeout(150); assert no_overlap(parts) == len(parts), (W, H)
        assert no_overlap(['#dock', '#btnFollow', '.zoom', '.search', '#btnMenu']) == 5, (W, H)                       # 画面下の 1 枚と、地図上の部品が重ならない
        dk, v, o, pk, pa = box('#dock'), box('[data-m=vacant]'), box('[data-m=occupied]'), box('[data-m=pickup]'), box('[data-m=pay]')
        assert dk['x'] == 0 and dk['width'] == W and abs(dk['y'] + dk['height'] - H) < 1 and dk['height'] < H * 0.45, (W, H, dk)   # 下端いっぱい、高さは画面の 45% 未満
        assert v['y'] == o['y'] and pk['y'] == pa['y'] and v['x'] < o['x'] and pk['x'] < pa['x'] and v['y'] < pk['y'], (v, o, pk, pa)   # 上段 空車・実車、下段 迎車・支払
        assert min(b_['height'] for b_ in (v, o, pk, pa)) >= 56 and min(b_['width'] for b_ in (v, o, pk, pa)) >= W * 0.42, (W, H)     # 押しやすい大きさ
        assert float(pg.evaluate("getComputedStyle(document.querySelector('[data-m=occupied]')).opacity")) == 1                     # 押していないボタンも薄くしない
    pg.set_viewport_size({'width': 390, 'height': 844}); press('pickup'); press('occupied'); pg.wait_for_function("__app.state.meter==='occupied'"); drive(2000); pg.screenshot(path='/tmp/sim_portrait.png')
    for W, H in ((900, 560), (1024, 600), (1180, 820), (1280, 800)):
        pg.set_viewport_size({'width': W, 'height': H}); pg.wait_for_timeout(150); assert no_overlap(parts) == len(parts), (W, H)
        v, o, pa, pk = box('[data-m=vacant]'), box('[data-m=occupied]'), box('[data-m=pay]'), box('[data-m=pickup]')
        assert v['x'] > W * 0.78 and v['y'] < H * 0.1 and v['y'] < o['y'] < pa['y'] and pa['y'] + pa['height'] > H * 0.9, (W, H, v, o, pa)   # 右端に上から 空車・実車・支払
        assert W * 0.24 < pk['x'] < W * 0.28 and pk['y'] + pk['height'] > H * 0.9, (W, H, pk)                                               # 迎車は下段の左から 2 番目
    pg.set_viewport_size({'width': 1180, 'height': 820}); pg.wait_for_timeout(150); pg.screenshot(path='/tmp/sim_land.png')
    pg.click('#btnMenu'); pg.wait_for_selector('#sheet .menu'); sh = box('#sheet'); assert no_overlap(['#sheet', '#fare', '[data-m=vacant]', '[data-m=pay]']) == 4, sh; pg.click('#sheet [data-a=x]')
    press('vacant'); pg.wait_for_function("__app.state.meter==='vacant'"); pg.set_viewport_size({'width': 390, 'height': 844})

    # 11) 有料版の設定に差し替えると、配車記録・探索ナビ・統計オーバーレイ・高速 IC が使える。運営側のキーがあれば入力画面は出ない
    c2 = b.new_context(timezone_id=DAY_TZ, viewport={'width': 390, 'height': 844}, geolocation={'latitude': START[0], 'longitude': START[1], 'accuracy': 8}, permissions=['geolocation'], locale='ja-JP')
    c2.route('**/js/config.js', lambda r: r.fulfill(status=200, content_type='text/javascript', body="export const EDITION = 'pro'; export const MAPS_KEY = 'OPERATOR_KEY'; export const SUPABASE_URL = ''; export const SUPABASE_KEY = ''; export const BILLING = false; export const PRICE_LABEL = '';"))
    c2.route('https://routes.googleapis.com/**', lambda r: (keys.append(r.request.headers.get('x-goog-api-key')), r.fulfill(status=200, content_type='application/json', body=json.dumps(routes))))
    keys = []; q = c2.new_page(); q.on('pageerror', lambda e: errors.append('pro pageerror: ' + str(e))); q.add_init_script(path=os.path.join(ROOT, 'tests', 'stub.js'))
    q.goto(URL); q.wait_for_function('window.__map && window.__app.state.me'); assert q.evaluate('__app.edition') == 'pro' and q.locator('#legend').is_visible() and q.locator('#sKey').count() == 0
    q.evaluate('window.__map.h.click({latLng:new google.maps.LatLng(34.7025,135.4959)})'); q.wait_for_selector('#pinBar [data-a=rec]'); q.click('#pinBar [data-a=rec]'); q.wait_for_selector('#rTime')
    assert q.locator('#dialogBox [data-v]').count() == 0 and q.locator('#rAge').count() == 0                                   # 上客・危険客の項目は有料版にも無い
    q.click('#dialogBox [data-a=ok]'); rec = json.loads(q.evaluate('JSON.stringify(__app.state.records)')); assert len(rec) == 1 and set(rec[0]) == {'id', 'time', 'lat', 'lng', 'address', 'memo', 'type', 'createdAt', 'dow'}, rec
    q.click('#btnMenu'); items = [e.get_attribute('data-a') for e in q.locator('#sheet .menu [data-a]').element_handles()]; print('pro menu:', items)
    assert items == ['report', 'analysis', 'trips', 'explore', 'stats', 'legend', 'ic', 'traffic', 'fare', 'set'], items
    q.click('#sheet [data-a=explore]'); q.wait_for_selector('#sheet .routebox'); assert keys and keys[-1] == 'OPERATOR_KEY', keys; q.click('#sheet [data-a=x]')
    for a in ('stats', 'ic', 'set'):
        q.click('#btnMenu'); q.click(f'#sheet [data-a={a}]'); q.wait_for_timeout(200)
        if a == 'stats': q.click('#sheet [data-a=x]')
        if a == 'set': assert q.locator('#dialogBox [data-k=icEdit]').count() == 1 and q.locator('#dialogBox [data-a=key]').count() == 0; q.click('#dialogBox [data-a=close]')
    assert no_overlap_page(q, ['[data-m=vacant]', '[data-m=occupied]', '[data-m=pay]', '[data-m=pickup]', '#btnFollow', '#legend', '.zoom', '.search', '#btnMenu', '#fare']) == 10
    # 12) 営業日報と営業分析マップ：手上げ 1 件（¥600）とアプリ配車 1 件（¥1,200）を走ってから集計を見る
    def ride(pickup, meters, x0):
        if pickup: q.click('#meter [data-m=pickup]')
        q.click('#meter [data-m=occupied]'); q.wait_for_function("__app.state.meter==='occupied'")
        q.evaluate('''([x0, meters, per, lat, lng]) => { const t0 = Math.max(Date.now(), __app.state.fare.lastT || 0);
            for (let s = 1; s <= meters / 10; s++) __app.onPos({ lat, lng: lng + (x0 + s * 10) / per, acc: 5, spd: 10, hdg: 90, t: t0 + s * 1000 }); }''', [x0, meters, PER_DEG, START[0], START[1]])
        q.click('#meter [data-m=pay]'); q.wait_for_function("__app.state.meter==='pay'"); q.click('#meter [data-m=vacant]'); q.wait_for_function("__app.state.meter==='vacant'"); q.wait_for_timeout(250)
    ride(False, 500, 0); ride(True, 1500, 0)
    q.click('#btnMenu'); q.click('#sheet [data-a=report]'); q.wait_for_selector('#sheet .kpi'); rp = q.inner_text('#sheet'); print('report:', ' | '.join(l for l in rp.split('\n') if l.strip())[:330])
    g0 = q.evaluate('window.__geo||0'); assert '福島' not in rp and q.locator('#sheet [data-a=addr]').count() == 1           # 日報を開いただけでは住所を問い合わせない
    q.click('#sheet [data-a=addr]'); q.wait_for_function("document.querySelector('#sheet .list:not(.shift)')?.innerText.includes('福島')"); g1 = q.evaluate('window.__geo')
    assert 1 <= g1 - g0 <= 4 and q.locator('#sheet [data-a=addr]').count() == 0, (g0, g1); q.click('#sheet [data-a=next]'); q.wait_for_function("document.querySelector('#sheet').innerText.includes('この日の乗車記録はありません')"); q.click('#sheet [data-a=prev]'); q.wait_for_function("document.querySelector('#sheet').innerText.includes('福島')")
    assert q.evaluate('window.__geo') == g1; rp = q.inner_text('#sheet'); print('address on demand OK', g0, g1)   # 一度取得した住所は保存され、再取得しない
    assert '¥1,800' in rp and '2 件' in rp and '手上げ（1件）' in rp and 'アプリ（1件）' in rp and '¥600' in rp and '¥1,200' in rp and '¥900' in rp, rp
    q.screenshot(path='/tmp/sim_report.png')
    q.click('#sheet [data-a=prev]'); q.wait_for_function("document.querySelector('#sheet').innerText.includes('この日の乗車記録はありません')"); assert '¥0' in q.inner_text('#sheet .kpi')
    q.click('#sheet [data-a=next]'); q.wait_for_function("document.querySelector('#sheet').innerText.includes('¥1,800')")
    q.click('#sheet [data-a=map]'); q.wait_for_function("document.querySelector('#sheet h2').innerText.includes('営業分析マップ')")
    live = lambda: q.evaluate("(() => { const o = __ov.filter(o => o.map); return { lines: o.filter(v => v.o.path && v.o.strokeOpacity === .85).map(v => v.o.strokeColor).sort(), heat: o.filter(v => v.o.radius === 130).length, price: o.filter(v => v.o.icon && v.o.icon.url && decodeURIComponent(v.o.icon.url).includes('¥')).length }; })()")
    a = live(); print('analysis overlays:', a); assert a == {'lines': ['#2f5fe0', '#f08c2e'], 'heat': 0, 'price': 2}, a      # 手上げ＝青、アプリ＝オレンジ、売上ラベル 2 件
    assert '¥1,800' in q.inner_text('#sheet .kpi'); q.screenshot(path='/tmp/sim_analysis.png')
    q.click('#sheet [data-v=heat]'); q.wait_for_timeout(250); assert live()['heat'] == 2                                         # 乗車地点は 500m 離れた 2 か所 → 2 マス
    q.click('#sheet [data-v=routes]'); q.wait_for_timeout(250); a = live(); assert a['lines'] == [] and a['price'] == 0 and a['heat'] == 2, a
    q.click('#sheet [data-v=d7]'); q.wait_for_timeout(250); assert '直近7日間' in q.inner_text('#sheet .kpi') and '2 件' in q.inner_text('#sheet .kpi')
    other = (time.localtime().tm_wday + 2) % 7                                                                                   # 今日ではない曜日（JS の曜日番号）
    q.select_option('#anaDow', str(other)); q.wait_for_timeout(250); assert '0 件' in q.inner_text('#sheet .kpi') and live()['heat'] == 0
    q.select_option('#anaDow', ''); q.wait_for_timeout(250); assert '2 件' in q.inner_text('#sheet .kpi')
    q.click('#sheet [data-a=x]'); q.wait_for_timeout(200); a = live(); assert a == {'lines': [], 'heat': 0, 'price': 0}, a          # 閉じたら地図から消える
    q.set_viewport_size({'width': 1180, 'height': 820}); q.click('#btnMenu'); q.click('#sheet [data-a=analysis]'); q.wait_for_selector('#sheet .kpi'); q.click('#sheet [data-v=routes]'); q.wait_for_timeout(250)
    assert no_overlap_page(q, ['#sheet', '#fare', '[data-m=vacant]', '[data-m=pay]', '#btnMenu']) == 5; q.screenshot(path='/tmp/sim_analysis_land.png'); q.click('#sheet [data-a=x]')
    c2.close(); print('pro edition OK')
    # 13) 課金ができるまでの仮の切り替え：?edition=pro で有料版、?edition=free で無料版に戻る
    c3 = b.new_context(timezone_id=DAY_TZ, viewport={'width': 390, 'height': 844}, geolocation={'latitude': START[0], 'longitude': START[1], 'accuracy': 8}, permissions=['geolocation'], locale='ja-JP')
    e = c3.new_page(); e.add_init_script(path=os.path.join(ROOT, 'tests', 'stub.js'))
    e.goto(URL + '?edition=pro'); e.wait_for_function('window.__map'); assert e.evaluate('[__app.edition, location.search]') == ['pro', '']
    e.goto(URL); e.wait_for_function('window.__map'); assert e.evaluate('__app.edition') == 'pro'
    e.goto(URL + '?edition=free'); e.wait_for_function('window.__map'); assert e.evaluate('__app.edition') == 'free'
    # 設定画面からも切り替えられる。切り替えてもメーターの状態と乗車記録は残る
    e.click('#meter [data-m=pickup]'); e.wait_for_function("__app.state.meter==='pickup'")
    e.click('#btnMenu'); e.click('#sheet [data-a=set]'); assert 'on' in e.get_attribute('#dialogBox [data-v=free]', 'class'); e.click('#dialogBox [data-v=pro]')
    e.wait_for_function("window.__map && __app.edition==='pro'"); assert e.evaluate('[__app.state.meter, __app.state.total]') == ['pickup', 400]
    e.click('#btnMenu'); assert e.locator('#sheet [data-a=report]').count() == 1; e.click('#sheet [data-a=set]'); e.click('#dialogBox [data-v=free]')
    e.wait_for_function("window.__map && __app.edition==='free'"); e.click('#btnMenu'); assert e.locator('#sheet [data-a=report]').count() == 0
    print('edition switch OK')
    # 14) 料金の設定：地域を選ぶと料金表が変わる。乗車の途中では変えられない
    dlg = lambda: (e.click('#sheet [data-a=x]') if e.locator('#sheet').is_visible() else None, e.click('#btnMenu'), e.click('#sheet [data-a=set]'), e.wait_for_selector('#sFare'))
    assert e.evaluate('__app.state.meter') == 'pickup'; dlg(); assert e.locator('#sFare').is_disabled() and '空車のとき' in e.inner_text('#dialogBox'); e.click('#dialogBox [data-a=close]')
    e.click('#meter [data-m=vacant]'); e.wait_for_function("__app.state.meter==='vacant'"); dlg(); assert not e.locator('#sFare').is_disabled() and e.input_value('#sFare') == 'osaka'
    e.select_option('#sFare', 'tokyo'); e.wait_for_function("__app.state.fc.base===500"); assert '1km まで ¥500' in e.inner_text('#sFareBox') and '232m' in e.inner_text('#sFareBox')
    e.fill('#sFareBox [data-fk=pickup]', '500'); e.dispatch_event('#sFareBox [data-fk=pickup]', 'change'); assert e.evaluate('__app.state.fc.pickup') == 500; e.click('#dialogBox [data-a=close]')
    e.click('#meter [data-m=pickup]'); e.wait_for_function("__app.state.total===500"); e.click('#meter [data-m=occupied]'); e.wait_for_function("__app.state.meter==='occupied' && __app.state.total===1000")
    e.click('#meter [data-m=vacant]'); e.wait_for_function("__app.state.meter==='vacant'")
    dlg(); e.select_option('#sFare', 'custom'); e.wait_for_selector('#sFareBox [data-fk=base]'); assert e.input_value('#sFareBox [data-fk=base]') == '500' and e.input_value('#sFareBox [data-fk=pickup]') == '500'   # 直前の料金表が出発点
    e.fill('#sFareBox [data-fk=base]', '730'); e.dispatch_event('#sFareBox [data-fk=base]', 'change'); e.fill('#sFareBox [data-fk=unitDist]', '0'); e.dispatch_event('#sFareBox [data-fk=unitDist]', 'change')
    assert e.evaluate('[__app.state.fc.base, __app.state.fc.unitDist]') == [730, 231] and e.input_value('#sFareBox [data-fk=unitDist]') == '231'; e.screenshot(path='/tmp/sim_fare_set.png'); e.click('#dialogBox [data-a=close]')
    e.click('#meter [data-m=occupied]'); e.wait_for_function("__app.state.total===730"); e.click('#meter [data-m=vacant]'); e.wait_for_function("__app.state.meter==='vacant'")
    e.reload(); e.wait_for_function('window.__map'); assert e.evaluate('[__app.state.fc.name, __app.state.fc.base]') == ['自由設定', 730]   # 設定は残る
    e.click('#btnMenu'); e.click('#sheet [data-a=fare]'); assert '自由設定' in e.inner_text('#dialogBox') and '¥730' in e.inner_text('#dialogBox'); e.click('#dialogBox [data-a=close]')
    c3.close(); print('fare settings OK')
    b.close()

fb = [u for u in requests[:pro_from] + requests[pro_to:] if 'firebase' in u or 'firebasedatabase' in u or ('supabase.co' in u and not u.endswith('/rest/v1/feedback')) or 'vendor/supabase' in u]   # 無料版がサーバーに送るのは、有料版の案内の記録だけ。連携用の部品も読み込まない
assert not fb, ('サーバーへの通信があってはいけない', fb[:3])
print('no server traffic OK')
print('ERRORS:', errors if errors else 'none')
sys.exit(1 if errors else 0)
