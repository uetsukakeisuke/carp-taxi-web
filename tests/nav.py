# ナビ画面（案内名・曲がり角の概略図・高速の IC/JCT 案内）のテスト。Playwright と Chrome が必要。
import json, os, threading, http.server, functools
from playwright.sync_api import sync_playwright
import time as _t
_o = 12 - _t.gmtime().tm_hour; _o = _o + 24 if _o < -12 else _o
DAY_TZ = 'Etc/GMT' + ('' if _o == 0 else ('-' if _o > 0 else '+') + str(abs(_o)))   # テストを夜に動かしても深夜割増がかからないよう、いつも正午ごろになる時刻帯

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = 8768
srv = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(http.server.SimpleHTTPRequestHandler, directory=ROOT))
srv.RequestHandlerClass.log_message = lambda *a: None
threading.Thread(target=srv.serve_forever, daemon=True).start()
URL = f'http://127.0.0.1:{PORT}/'

def enc(pts):  # Google のポリライン形式
    out, pl, pg = '', 0, 0
    for la, lo in pts:
        for v, prev in ((round(la * 1e5), pl), (round(lo * 1e5), pg)):
            d = v - prev; d = ~(d << 1) if d < 0 else d << 1
            while d >= 0x20: out += chr((0x20 | (d & 0x1f)) + 63); d >>= 5
            out += chr(d + 63)
        pl, pg = round(la * 1e5), round(lo * 1e5)
    return out

START = (34.6975, 135.4868)
E = 91522.0  # 緯度 34.7° での経度 1° ぶんの距離（m）
N = 110940.0
# 東へ 1km → 南平台の交差点を右折（南へ 1km）→ 高速に入って東へ 8km（途中に JCT と出口）→ 一般道を北へ 500m
P = [(START[0], START[1] + i * 100 / E) for i in range(11)]
P += [(START[0] - i * 100 / N, START[1] + 1000 / E) for i in range(1, 11)]
P += [(START[0] - 1000 / N, START[1] + (1000 + i * 200) / E) for i in range(1, 41)]
P += [(START[0] - (1000 - i * 100) / N, START[1] + 9000 / E) for i in range(1, 6)]
ins = lambda d, m, t: {"distanceMeters": d, "navigationInstruction": {"maneuver": m, "instructions": t}}
routes = {"routes": [{"duration": "1200s", "distanceMeters": 10500, "description": "阪神高速", "polyline": {"encodedPolyline": enc(P)}, "legs": [{"steps": [
    ins(1000, "DEPART", "東に進む"), ins(1000, "TURN_RIGHT", "南平台（交差点）を右折して なにわ筋 に入る"), ins(1200, "RAMP_LEFT", "福島出入口 から 阪神高速11号池田線 に入る"),
    ins(3800, "FORK_RIGHT", "右側の出口 環状線 JCT を使って 阪神高速1号環状線 に入る"), ins(3000, "RAMP_LEFT", "森之宮 IC 出口を 中央大通 方面に向かって進む"), ins(500, "TURN_LEFT", "左折して 玉造筋 に入る")]}]}]}
at = lambda east=0, south=0, north=0: {'lat': START[0] - south / N + north / N, 'lng': START[1] + east / E, 'acc': 5, 'spd': 12}
errors = []

with sync_playwright() as pw:
    b = pw.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    c = b.new_context(timezone_id=DAY_TZ, viewport={'width': 390, 'height': 844}, geolocation={'latitude': START[0], 'longitude': START[1], 'accuracy': 8}, permissions=['geolocation'], locale='ja-JP')
    c.route('https://routes.googleapis.com/**', lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps(routes)))
    p = c.new_page(); p.add_init_script(path=os.path.join(ROOT, 'tests', 'stub.js')); p.add_init_script("window.__SB = { url: '', key: '' };")
    p.on('pageerror', lambda e: errors.append(str(e))); p.on('console', lambda m: errors.append(m.text) if m.type == 'error' and 'Failed to load resource' not in m.text else None)
    p.goto(URL + '?edition=pro'); p.wait_for_function('window.__map && __app.state.me')
    go = lambda q: (p.evaluate('q=>__app.onPos({...q, t: Date.now()})', q), p.wait_for_timeout(60))
    txt = lambda s: p.inner_text(s)
    vis = lambda s: p.locator(s).is_visible()
    def no_overlap(sels):
        bx = [(s, p.locator(s).first.bounding_box()) for s in sels if p.locator(s).first.is_visible()]
        for i, (sa, A) in enumerate(bx):
            for sb, B in bx[i + 1:]:
                assert A['x'] + A['width'] <= B['x'] + 1 or B['x'] + B['width'] <= A['x'] + 1 or A['y'] + A['height'] <= B['y'] + 1 or B['y'] + B['height'] <= A['y'] + 1, ('重なり', sa, sb, A, B)
        return len(bx)

    p.evaluate('d=>__app.previewRoute(d, "テスト目的地")', {'lat': P[-1][0], 'lng': P[-1][1]}); p.wait_for_selector('#sheet [data-a=go]'); p.click('#sheet [data-a=go]'); p.wait_for_function('!!__app.state.nav')
    # 1) 一般道：交差点の名前を大きく、案内文を小さく。300m より手前では概略図は出ない
    go(at(east=500)); assert txt('#navDist') == '500m' and txt('#navText') == '南平台' and '右折して' in txt('#navSub') and txt('#navArrow') == '↱'
    assert not vis('#navSketch') and not vis('#navHw') and 'hw' not in (p.get_attribute('#nav', 'class') or '') and '福島出入口' in txt('#navNext')
    assert p.evaluate("__ov.filter(o=>o.o.strokeColor==='#1a3fd0'&&o.map).length") == 1                                    # 目的地への直線
    # 2) 300m 手前から曲がり角の概略図。右折なので、線は中心から右へ抜ける
    go(at(east=750)); assert vis('#navSketch') and txt('#navDist') == '250m'
    d = p.get_attribute('#navSketch path:nth-of-type(3)', 'd'); xy = [tuple(map(float, q.split(' '))) for q in d.replace('M', '').split('L')]
    assert abs(xy[0][0] - 110) < 2 and xy[0][1] > 120 and xy[-1][0] > 145 and abs(xy[-1][1] - 78) < 3, xy; p.screenshot(path='/tmp/nav_turn.png')
    assert no_overlap(['.navcol', '#dock', '.navbottom', '#navSpeed', '.navside']) == 5
    # 3) 高速に入る手前：緑の表示になり、この先の IC・JCT が近いものを下にして並ぶ
    go(at(east=1000, south=600)); assert txt('#navText') == '福島出入口' and 'hw' in p.get_attribute('#nav', 'class') and vis('#navHw')
    rows = p.locator('#navHw > div').all_inner_texts(); assert len(rows) == 3 and '森之宮IC' in rows[0] and '環状線JCT' in rows[1] and '福島出入口' in rows[2] and '400m' in rows[2] and '1.6km' in rows[1] and '5.4km' in rows[0], rows
    go(at(east=1000, south=800)); assert vis('#navSketch') and vis('#navHw'); p.screenshot(path='/tmp/nav_hw.png'); assert no_overlap(['.navcol', '#dock', '.navbottom', '#navSpeed', '.navside']) == 5
    # 6) タブレット横向き：左の列に案内、左下に到着予定と料金。ほかの部品と重ならない
    p.set_viewport_size({'width': 1180, 'height': 820}); go(at(east=1000, south=810)); p.wait_for_timeout(150); assert vis('#navSketch') and vis('#navHw')
    n = no_overlap(['.navcol', '.navbottom', '.fare', '#meter [data-m=vacant]', '#meter [data-m=occupied]', '#meter [data-m=pay]', '#meter [data-m=pickup]', '#navSpeed', '.navside']); assert n == 9, n; p.screenshot(path='/tmp/nav_wide.png')
    box = p.locator('.navcol').bounding_box(); assert box['x'] < 20 and box['width'] == 440; p.set_viewport_size({'width': 390, 'height': 844}); p.wait_for_timeout(100)
    # 4) 高速の上：次の JCT までの距離、その先、残りの一覧
    go(at(east=1500, south=1000)); assert txt('#navText') == '環状線JCT' and txt('#navDist') == '700m' and not vis('#navSketch') and '森之宮IC' in txt('#navNext'), (txt('#navText'), txt('#navDist'))
    rows = p.locator('#navHw > div').all_inner_texts(); assert len(rows) == 2 and '森之宮IC' in rows[0] and '4.5km' in rows[0] and '環状線JCT' in rows[1] and '700m' in rows[1], rows
    assert txt('#navRemD') == '8.0km' and '分' in txt('#navRemT') and ':' in txt('#navEta')
    go(at(east=3000, south=1000)); assert txt('#navText') == '森之宮IC' and txt('#navDist') == '3.0km' and '玉造筋' in txt('#navNext') and p.locator('#navHw > div').count() == 1
    # 5) 高速を降りたあとは青に戻り、一覧は消える
    go(at(east=8800, south=1000)); assert txt('#navText') == '玉造筋' and txt('#navDist') == '200m' and vis('#navSketch') and not vis('#navNext')
    d = p.get_attribute('#navSketch path:nth-of-type(3)', 'd'); xy = [tuple(map(float, q.split(' '))) for q in d.replace('M', '').split('L')]; assert xy[-1][0] < 75, xy   # 東向きから北へ＝左折なので、線は左へ抜ける
    go(at(east=9000, south=800)); assert txt('#navText') == '目的地' and 'hw' not in (p.get_attribute('#nav', 'class') or '') and not vis('#navHw') and not vis('#navSketch')
    # 7) 終了すると、目的地への直線も消える
    p.click('#navEnd'); assert p.evaluate("__ov.filter(o=>o.o.strokeColor==='#1a3fd0'&&o.map).length") == 0 and not vis('.navcol')
    b.close()
print('nav OK'); print('ERRORS:', errors or 'none')
assert not errors
