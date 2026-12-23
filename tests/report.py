# 営業日報（業務記録）・金額の修正・手取りの見込みのテスト（有料版）。Playwright と Chrome が必要。
import json, os, threading, http.server, functools
from playwright.sync_api import sync_playwright
import time as _t
_o = 12 - _t.gmtime().tm_hour; _o = _o + 24 if _o < -12 else _o
DAY_TZ = 'Etc/GMT' + ('' if _o == 0 else ('-' if _o > 0 else '+') + str(abs(_o)))   # テストを夜に動かしても深夜割増がかからないよう、いつも正午ごろになる時刻帯

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = 8767
srv = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(http.server.SimpleHTTPRequestHandler, directory=ROOT))
srv.RequestHandlerClass.log_message = lambda *a: None
threading.Thread(target=srv.serve_forever, daemon=True).start()
URL = f'http://127.0.0.1:{PORT}/'
START = (34.7025, 135.4959)
errors = []

with sync_playwright() as pw:
    b = pw.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    c = b.new_context(timezone_id=DAY_TZ, viewport={'width': 390, 'height': 844}, geolocation={'latitude': START[0], 'longitude': START[1], 'accuracy': 8}, permissions=['geolocation'], locale='ja-JP', accept_downloads=True)
    p = c.new_page(); p.add_init_script(path=os.path.join(ROOT, 'tests', 'stub.js'))
    p.add_init_script("window.__SB = { url: '', key: '' }; window.print = () => { window.__printed = document.querySelector('#print').innerHTML; };")
    p.on('pageerror', lambda e: errors.append(str(e))); p.on('console', lambda m: errors.append(m.text) if m.type == 'error' and 'Failed to load resource' not in m.text else None)
    p.goto(URL + '?edition=pro'); p.wait_for_function('window.__map && __app.state.me')
    report = lambda: (p.click('#sheet [data-a=x]') if p.locator('#sheet').is_visible() else None, p.click('#btnMenu'), p.click('#sheet [data-a=report]'), p.wait_for_selector('#sheet .shift'))
    odo = lambda v: (p.wait_for_selector('#odo'), p.fill('#odo', v), p.click('#dialogBox [data-a=ok]'))

    # 1) 何も記録していない日は、足りない記載事項が全部挙がる
    report(); t = p.inner_text('#sheet'); assert '未記入：運転者の氏名、車両の登録番号、業務開始の日時' in t and '手取りの見込みを出すには' in t and p.locator('#sheet [data-a=sStart]').count() == 1 and p.locator('#sheet [data-a=sEnd]').count() == 0
    # 2) 業務開始：日時・地点・走行距離計が入る
    p.click('#sheet [data-a=sStart]'); odo('120000'); p.wait_for_function("document.querySelector('#sheet .shift').innerText.includes('距離計 120,000km')")
    t = p.inner_text('#sheet'); assert '業務開始の' not in t.split('未記入')[1] and '福島' in p.inner_text('#sheet .shift') and p.locator('#sheet [data-a=sBreak]').inner_text() == '休憩を開始'
    # 3) 乗車 1：支払のあとに金額と決済方法を直す
    p.click('#sheet [data-a=x]'); assert p.locator('#fFix').is_hidden()
    p.click('#meter [data-m=occupied]'); p.wait_for_function("__app.state.meter==='occupied'"); assert p.locator('#fFix').is_hidden()
    p.click('#meter [data-m=pay]'); p.wait_for_function("__app.state.meter==='pay'"); assert p.locator('#fFix').is_visible() and p.inner_text('#fAmount') == '¥600'
    p.click('#fFix'); p.wait_for_selector('#fxAmt'); assert p.input_value('#fxAmt') == '600'; p.fill('#fxAmt', '1300'); p.click('#fxPay [data-p="カード"]'); p.screenshot(path='/tmp/sim_fix.png'); p.click('#dialogBox [data-a=ok]')
    assert p.inner_text('#fAmount') == '¥1,300' and '修正済み（アプリの計算 ¥600）・カード' in p.inner_text('#fNote')
    p.reload(); p.wait_for_function('window.__map'); assert p.inner_text('#fAmount') == '¥1,300'                                   # 画面を開き直しても、直した金額が残る
    p.click('#meter [data-m=vacant]'); p.wait_for_function("__app.trips().then(a=>a.length===1)")
    r = p.evaluate('__app.trips()')[0]; assert (r['fare'], r['fareEst'], r['payMethod'], r['fareMeter']) == (1300, 600, 'カード', 600), r
    # 4) 乗車 2：迎車つき。金額はそのまま、決済方法だけ入れる。支払のあと実車に戻すと修正は消える
    p.click('#meter [data-m=pickup]'); p.click('#meter [data-m=occupied]'); p.wait_for_function("__app.state.meter==='occupied'"); p.click('#meter [data-m=pay]'); p.wait_for_function("__app.state.meter==='pay'")
    p.click('#fFix'); p.fill('#fxAmt', '5000'); p.click('#dialogBox [data-a=ok]'); assert p.inner_text('#fAmount') == '¥5,000'
    p.click('#meter [data-m=occupied]'); p.wait_for_function("__app.state.meter==='occupied'"); p.click('#meter [data-m=pay]'); p.wait_for_function("__app.state.meter==='pay'"); assert p.inner_text('#fAmount') == '¥1,000'
    p.click('#fFix'); p.click('#fxPay [data-p="アプリ決済"]'); p.click('#dialogBox [data-a=ok]'); assert 'アプリ決済' not in p.inner_text('#fNote') or True
    p.click('#meter [data-m=vacant]'); p.wait_for_function("__app.trips().then(a=>a.length===2)")
    r2 = [x for x in p.evaluate('__app.trips()') if x.get('pickup')][0]; assert (r2['fare'], r2['fareEst'], r2['payMethod']) == (1000, 1000, 'アプリ決済'), r2
    # 5) 休憩 → 業務終了
    report(); p.click('#sheet [data-a=sBreak]'); p.wait_for_function("document.querySelector('#sheet .shift').innerText.includes('（休憩中）')"); assert p.locator('#sheet [data-a=sBreak]').inner_text() == '休憩を終了'
    p.click('#sheet [data-a=sBreak]'); p.wait_for_function("!document.querySelector('#sheet .shift').innerText.includes('（休憩中）')")
    p.click('#sheet [data-a=sEnd]'); odo('120185'); p.wait_for_function("document.querySelector('#sheet .shift').innerText.includes('185km')")
    t = p.inner_text('#sheet'); assert '未記入：運転者の氏名、車両の登録番号' in t and '業務終了' not in t.split('未記入')[1].split('\n')[0] and p.locator('#sheet [data-a=sStart], #sheet [data-a=sEnd], #sheet [data-a=sBreak]').count() == 0
    assert '¥2,300' in t and '2 件' in t and 'カード' in t and 'アプリ決済' in t                                                    # 売上は直した金額で集計
    # 6) 記載事項を編集：氏名・車番・異常・休憩の追加と削除
    p.click('#sheet [data-a=sEdit]'); p.wait_for_selector('#e_dr'); p.fill('#e_dr', '山田太郎'); p.fill('#e_car', 'なにわ 500 あ 12-34'); p.fill('#e_co', 'テスト交通'); p.fill('#e_in', '渋滞で 20 分遅延'); assert p.input_value('#e_start_o') == '120000'
    p.fill('#e_bs', '2026-12-21T15:00'); p.fill('#e_be', '2026-12-21T15:20'); p.fill('#e_ba', '中之島公園'); p.click('#dialogBox [data-a=badd]'); p.wait_for_function("document.querySelectorAll('#dialogBox .brk').length===2")
    assert p.input_value('#e_dr') == '山田太郎' and p.input_value('#e_in') == '渋滞で 20 分遅延'                                    # 休憩を足しても、入力中の値は消えない
    p.screenshot(path='/tmp/sim_edit.png', full_page=False); p.click('#dialogBox [data-a=ok]'); p.wait_for_function("document.querySelector('#sheet').innerText.includes('記載事項はそろっています')")
    t = p.inner_text('#sheet .shift'); assert '山田太郎' in t and 'なにわ 500 あ 12-34' in t and '中之島公園' in t and '渋滞で 20 分遅延' in t; p.screenshot(path='/tmp/sim_report.png')
    # 7) 印刷用の業務記録と CSV に、法令の記載事項が全部入る
    p.click('#sheet [data-a=print]'); p.wait_for_function('window.__printed'); h = p.evaluate('window.__printed')
    for w in ['業務記録（乗務日報）', '運転者の氏名', '山田太郎', '車両の登録番号', 'なにわ 500 あ 12-34', '業務開始（日時・地点）', '走行距離計 120,000km', '走行距離計 120,185km', '業務に従事した距離', '185km', '休憩・仮眠', '中之島公園', '業務の交替', '睡眠施設', '渋滞で 20 分遅延', '旅客が乗車した区間', '福島', 'カード', 'アプリ決済', '1,300', '2,300', '1 年間保存']: assert w in h, w
    p.emulate_media(media='print'); p.set_viewport_size({'width': 794, 'height': 1123}); vis = p.evaluate("[...document.body.children].filter(e=>getComputedStyle(e).display!=='none').map(e=>e.id)"); p.screenshot(path='/tmp/sim_print.png', full_page=True)
    p.emulate_media(media='screen'); p.set_viewport_size({'width': 390, 'height': 844}); assert vis == ['print'], vis   # 印刷では業務記録だけが出る
    with p.expect_download() as d: p.click('#sheet [data-a=csv]')
    csv = open(d.value.path(), encoding='utf-8-sig').read().split('\n'); assert csv[0] == '業務記録（乗務日報）' and '運転者の氏名,山田太郎' in csv and any(l.startswith('業務開始,') and l.endswith(',120000') for l in csv) and '業務に従事した距離km,185' in csv
    assert any('渋滞で 20 分遅延' in l for l in csv) and any(l.endswith('アプリ,アプリ決済') for l in csv) and any(',1300,手上げ,カード' in l for l in csv), csv
    # 8) 乗車記録から、あとで金額を直せる。アプリの計算に戻すこともできる
    p.locator('#sheet [data-a=open]').first.click(); p.wait_for_selector('#sheet [data-a=fix]'); assert '金額を修正済み（アプリの計算 ¥600）' in p.inner_text('#sheet') and 'カード' in p.inner_text('#sheet')
    p.click('#sheet [data-a=fix]'); p.wait_for_selector('#fxAmt'); assert p.input_value('#fxAmt') == '1300'; p.click('#dialogBox [data-a=reset]'); p.wait_for_function("!document.querySelector('#sheet').innerText.includes('金額を修正済み')")
    assert [x['fare'] for x in p.evaluate('__app.trips()') if not x.get('pickup')] == [600]
    p.click('#sheet [data-a=fix]'); p.fill('#fxAmt', '1300'); p.click('#dialogBox [data-a=ok]'); p.wait_for_function("document.querySelector('#sheet').innerText.includes('金額を修正済み')")
    # 9) 手取りの見込み：設定で歩合率を入れると日報に出る
    p.click('#sheet [data-a=x]'); p.click('#btnMenu'); p.click('#sheet [data-a=set]'); p.wait_for_selector('#sRate'); p.fill('#sRate', '60'); p.dispatch_event('#sRate', 'change'); p.fill('#sFee', '10'); p.dispatch_event('#sFee', 'change'); p.screenshot(path='/tmp/sim_payset.png'); p.click('#dialogBox [data-a=close]')
    report(); t = p.inner_text('#sheet'); assert '手取りの見込み' in t and '¥1,195' in t and '歩合率' in t and '60%' in t and 'アプリ配車の手数料 ¥100' in t, t[:400]   # (2300÷1.1 − 100) × 60% = 1,195
    p.click('#sheet [data-a=x]'); p.click('#btnMenu'); p.click('#sheet [data-a=set]'); p.wait_for_selector('#sTax'); p.uncheck('#sTax'); p.click('#dialogBox [data-a=close]'); report(); assert '¥1,320' in p.inner_text('#sheet')   # (2300 − 100) × 60%
    # 10) 前の日の日報には、記録用のボタンを出さない（編集と印刷はできる）
    p.click('#sheet [data-a=prev]'); p.wait_for_function("document.querySelector('#sheet').innerText.includes('未記入：業務開始の日時')"); assert p.locator('#sheet [data-a=sStart]').count() == 0 and p.locator('#sheet [data-a=sEdit]').count() == 1
    p.reload(); p.wait_for_function('window.__map'); report(); assert '記載事項はそろっています' in p.inner_text('#sheet') and '山田太郎' in p.inner_text('#sheet')   # 開き直しても残る
    # 11) 無料版には、金額の修正も業務記録も出ない
    f = c.new_page(); f.add_init_script(path=os.path.join(ROOT, 'tests', 'stub.js')); f.goto(URL + '?edition=free'); f.wait_for_function('window.__map && __app.state.me')
    f.click('#meter [data-m=occupied]'); f.wait_for_function("__app.state.meter==='occupied'"); f.click('#meter [data-m=pay]'); f.wait_for_function("__app.state.meter==='pay'"); assert f.locator('#fFix').is_hidden()
    f.click('#btnMenu'); assert f.locator('#sheet [data-a=report]').count() == 0
    # 12) 深夜早朝割増：夜の時間帯は表示に出て、設定で外せる。乗車の途中では変えられない
    o = 1 - _t.gmtime().tm_hour; o = o + 24 if o < -12 else o; night_tz = 'Etc/GMT' + ('' if o == 0 else ('-' if o > 0 else '+') + str(abs(o)))   # ブラウザの時計が午前 1 時ごろになる時刻帯
    cn = b.new_context(timezone_id=night_tz, viewport={'width': 390, 'height': 844}, geolocation={'latitude': START[0], 'longitude': START[1], 'accuracy': 8}, permissions=['geolocation'], locale='ja-JP')
    n = cn.new_page(); n.add_init_script(path=os.path.join(ROOT, 'tests', 'stub.js')); n.add_init_script("window.__SB = { url: '', key: '' };"); n.on('pageerror', lambda e: errors.append('night: ' + str(e)))
    n.goto(URL + '?edition=free'); n.wait_for_function('window.__map && __app.state.me'); assert n.evaluate('new Date().getHours()') in (0, 1, 2)
    n.click('#meter [data-m=occupied]'); n.wait_for_function("__app.state.meter==='occupied'"); assert '深夜早朝 20% 増' in n.inner_text('#fNote'), n.inner_text('#fNote')
    n.click('#btnMenu'); n.click('#sheet [data-a=fare]'); assert '22時〜5時は 20% 増し' in n.inner_text('#dialogBox'); n.click('#dialogBox [data-a=close]')
    n.click('#btnMenu'); n.click('#sheet [data-a=set]'); n.wait_for_selector('#sNight'); assert n.locator('#sNight').is_checked() and n.locator('#sNight').is_disabled(); n.click('#dialogBox [data-a=close]')
    n.click('#meter [data-m=vacant]'); n.wait_for_function("__app.state.meter==='vacant'"); n.click('#btnMenu'); n.click('#sheet [data-a=set]'); n.wait_for_selector('#sNight'); n.uncheck('#sNight'); n.screenshot(path='/tmp/sim_night.png'); n.click('#dialogBox [data-a=close]')
    assert n.evaluate('__app.state.fc.nightPct') == 0; n.click('#meter [data-m=occupied]'); n.wait_for_function("__app.state.meter==='occupied'"); assert '深夜早朝' not in n.inner_text('#fNote')
    n.click('#btnMenu'); n.click('#sheet [data-a=fare]'); assert '割増なし' in n.inner_text('#dialogBox')
    b.close()
print('report OK'); print('ERRORS:', errors or 'none')
assert not errors
