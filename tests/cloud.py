# 有料版のサーバー連携（ログイン・記録のサーバー保存・位置共有）のテスト。
# 本物の Supabase の代わりに、同じ形で応答する模擬サーバーをこのファイルの中に持つ（Playwright と Chrome が必要）。
import json, os, re, base64, threading, http.server, functools, time
from urllib.parse import urlparse, parse_qs
from playwright.sync_api import sync_playwright
import time as _t
_o = 12 - _t.gmtime().tm_hour; _o = _o + 24 if _o < -12 else _o
DAY_TZ = 'Etc/GMT' + ('' if _o == 0 else ('-' if _o > 0 else '+') + str(abs(_o)))   # テストを夜に動かしても深夜割増がかからないよう、いつも正午ごろになる時刻帯

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = 8766
srv = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(http.server.SimpleHTTPRequestHandler, directory=ROOT))
srv.RequestHandlerClass.log_message = lambda *a: None
threading.Thread(target=srv.serve_forever, daemon=True).start()
URL = f'http://127.0.0.1:{PORT}/'
SB = 'https://mock.supabase.co'
START = (34.7025, 135.4959)

# ---- 模擬サーバー ----
users, tokens, trips, shares, kv, subs, clock = {}, {}, {}, {}, {}, {}, [0]   # users[email]={id,pw}  tokens[access]=uid  trips[(uid,id)]=row  shares[token]=row
CORS = {'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': '*'}
def stamp(): clock[0] += 1; return time.strftime('%Y-%m-%dT%H:%M:%S', time.gmtime(1797750000 + clock[0])) + '+00:00'
def b64(o): return base64.urlsafe_b64encode(json.dumps(o).encode()).decode().rstrip('=')
def session(email):
    u = users[email]; acc = f"{b64({'alg': 'HS256', 'typ': 'JWT'})}.{b64({'sub': u['id'], 'email': email, 'role': 'authenticated', 'aud': 'authenticated', 'exp': int(time.time()) + 3600})}.sig{len(tokens)}"
    tokens[acc] = u['id']
    return {'access_token': acc, 'token_type': 'bearer', 'expires_in': 3600, 'expires_at': int(time.time()) + 3600, 'refresh_token': 'r' + acc[-6:], 'user': user(email)}
def user(email): return {'id': users[email]['id'], 'aud': 'authenticated', 'role': 'authenticated', 'email': email, 'app_metadata': {}, 'user_metadata': {}, 'created_at': '2026-12-20T00:00:00Z'}
def handle(route):
    rq = route.request; u = urlparse(rq.url); q = {k: v[0] for k, v in parse_qs(u.query).items()}; path = u.path
    out = lambda status, body=None: route.fulfill(status=status, headers={**CORS, 'content-type': 'application/json'}, body='' if body is None else json.dumps(body))
    if rq.method == 'OPTIONS': return out(204)
    body = json.loads(rq.post_data) if rq.post_data else None
    uid = tokens.get((rq.headers.get('authorization') or '').replace('Bearer ', ''))
    if path == '/auth/v1/signup':
        if body['email'] in users: return out(422, {'code': 422, 'error_code': 'user_already_exists', 'msg': 'User already registered'})
        users[body['email']] = {'id': f'00000000-0000-4000-8000-{len(users):012d}', 'pw': body['password']}
        return out(200, user(body['email']) if 'confirm' in body['email'] else session(body['email']))   # 「confirm」を含むアドレスは、確認メールが必要な設定を模擬
    if path == '/auth/v1/token':
        if q.get('grant_type') == 'password':
            if users.get(body['email'], {}).get('pw') != body['password']: return out(400, {'code': 400, 'error_code': 'invalid_credentials', 'msg': 'Invalid login credentials'})
            return out(200, session(body['email']))
        return out(400, {'code': 400, 'msg': 'unsupported'})
    if path == '/auth/v1/logout': return out(204)
    if path == '/auth/v1/user': return out(200, user(next(e for e, v in users.items() if v['id'] == uid))) if uid else out(401, {'msg': 'no session'})
    if path == '/rest/v1/trips':
        if not uid: return out(401, {'message': 'JWT required'})
        if rq.method == 'POST':
            for r in body:
                assert r['user_id'] == uid, '他人の名前では書けない'; trips[(uid, r['id'])] = {**r, 'updated_at': stamp()}
            return out(201)
        rows = sorted((r for (o, _), r in trips.items() if o == uid), key=lambda r: (r['updated_at'], r['id']))
        if 'updated_at' in q: rows = [r for r in rows if r['updated_at'] > q['updated_at'].replace('gt.', '')]
        off = int(q.get('offset', 0)); return out(200, [{k: r[k] for k in ('id', 'data', 'deleted', 'updated_at')} for r in rows[off:off + int(q.get('limit', 1000))]])
    if path == '/rest/v1/subscriptions':   # 契約状態：本人は読むだけ
        if not uid: return out(401, {'message': 'JWT required'})
        if rq.method != 'GET': return out(403, {'message': 'new row violates row-level security policy'})
        return out(200, [subs[uid]] if uid in subs else [])
    if path == '/rest/v1/userdata':
        if not uid: return out(401, {'message': 'JWT required'})
        if KV_MISSING[0]: return out(404, {'code': 'PGRST205', 'message': "Could not find the table 'public.userdata' in the schema cache"})
        if rq.method == 'POST':
            for r in body:
                assert r['user_id'] == uid; kv[(uid, r['key'])] = {**r, 'updated_at': stamp()}
            return out(201)
        rows = sorted((r for (o, _), r in kv.items() if o == uid), key=lambda r: r['updated_at'])
        if 'updated_at' in q: rows = [r for r in rows if r['updated_at'] > q['updated_at'].replace('gt.', '')]
        return out(200, [{k: r[k] for k in ('key', 'value', 'updated_at')} for r in rows])
    if path == '/rest/v1/shares':
        if not uid: return out(401, {'message': 'JWT required'})
        if rq.method == 'POST': shares[body['token']] = {**body, 'updated_at': time.strftime('%Y-%m-%dT%H:%M:%S+00:00', time.gmtime())}; return out(201)
        tok = q.get('token', '').replace('eq.', '')
        if rq.method == 'PATCH':
            if tok in shares and shares[tok]['user_id'] == uid: shares[tok].update(body); shares[tok]['updated_at'] = time.strftime('%Y-%m-%dT%H:%M:%S+00:00', time.gmtime())
            return out(204)
        if rq.method == 'DELETE':
            for t in [t for t, s in shares.items() if s['user_id'] == uid and (t == tok or ('expires_at' in q and s['expires_at'] < q['expires_at'].replace('lt.', '')))]: del shares[t]
            return out(204)
    if path == '/rest/v1/rpc/get_share':
        s = shares.get(body['p_token']); ok = s and s['expires_at'] > time.strftime('%Y-%m-%dT%H:%M:%S', time.gmtime())
        return out(200, [{k: s.get(k) for k in ('lat', 'lng', 'heading', 'status', 'updated_at', 'expires_at')}] if ok else [])
    return out(404, {'message': 'not mocked: ' + rq.method + ' ' + path})

KV_MISSING = [False]
def fn(route):   # 課金のサーバー側の処理の代わり。申し込むと、すぐに契約が有効になったことにする
    rq = route.request; uid = tokens.get((rq.headers.get('authorization') or '').replace('Bearer ', '')); name = rq.url.rsplit('/', 1)[1]
    out = lambda status, body: route.fulfill(status=status, content_type='application/json', body=json.dumps(body))
    if rq.method != 'POST' or not uid: return out(401, {'error': 'ログインが必要です'})
    if name == 'checkout':
        if subs.get(uid, {}).get('status') == 'active': return out(200, {'already': True})
        subs[uid] = {'status': 'active', 'current_period_end': '2027-01-23T00:00:00+00:00', 'cancel_at_period_end': False}; return out(200, {'url': URL + '?paid=1'})
    if name == 'portal': return out(200, {'url': URL + '?portal=1'}) if uid in subs else out(400, {'error': '有料版の契約が見つかりません'})
    return out(404, {'error': 'not found'})
CONFIG_BILLING = "export const EDITION = 'free'; export const MAPS_KEY = 'K'; export const SUPABASE_URL = ''; export const SUPABASE_KEY = ''; export const BILLING = true; export const PRICE_LABEL = '月額 700 円（税込）';"
errors = []
def device(b, edition='pro', sb=True):
    c = b.new_context(timezone_id=DAY_TZ, viewport={'width': 390, 'height': 844}, geolocation={'latitude': START[0], 'longitude': START[1], 'accuracy': 8}, permissions=['geolocation'], locale='ja-JP')
    c.route(SB + '/**', handle); c.route('**/tile.openstreetmap.org/**', lambda r: r.fulfill(status=204, body=''))
    p = c.new_page(); p.add_init_script(path=os.path.join(ROOT, 'tests', 'stub.js'))
    p.add_init_script(f"window.__SB = {{ url: '{SB}', key: 'sb_publishable_test' }};" if sb else "window.__SB = { url: '', key: '' };")   # 本物のサーバーには決してつながない
    p.on('pageerror', lambda e: errors.append(str(e))); p.on('console', lambda m: errors.append(m.text) if m.type == 'error' and 'Failed to load resource' not in m.text else None)
    p.goto(URL + '?edition=' + edition); p.wait_for_function('window.__map && __app.state.me'); pump[:] = [p]
    return c, p
def account(p):
    if p.locator('#dialog').is_visible(): p.evaluate("document.querySelector('#dialog').hidden = true")
    if p.locator('#sheet').is_visible(): p.click('#sheet [data-a=x]')
    p.click('#btnMenu'); p.click('#sheet [data-a=account]'); p.wait_for_selector('#dialogBox h2')
def login(p, mail, pw, how='in'): account(p); p.fill('#aMail', mail); p.fill('#aPw', pw); p.click(f'#dialogBox [data-a={how}]')
def local(p): return p.evaluate("__app.trips().then(a=>a.map(t=>[t.id,!!t.synced]))")
def ride(p):  # 実車 → 空車 で乗車 1 件を作る
    n = len(local(p)); p.click('#meter [data-m=occupied]'); p.wait_for_function("__app.state.meter==='occupied'"); p.click('#meter [data-m=vacant]'); p.wait_for_function("__app.state.meter==='vacant'")
    p.wait_for_function("n=>__app.trips().then(a=>a.length>n)", arg=n)
pump = []  # 模擬サーバーの応答は Playwright の待ち時間の中で処理されるので、待つときは必ずページ側の待機を使う
def until(f, what, sec=8):
    t = time.time()
    while time.time() - t < sec:
        if f(): return
        pump[0].wait_for_timeout(100)
    raise AssertionError(what)
live = lambda uid: [r for (o, _), r in trips.items() if o == uid and not r['deleted']]

with sync_playwright() as pw:
    b = pw.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    # 1) サーバーの設定が無いとき、無料版のときは、アカウントや共有のメニューを出さない
    for ed, sb in (('pro', False), ('free', True)):
        c, p = device(b, ed, sb); p.click('#btnMenu'); assert p.locator('#sheet [data-a=account]').count() == 0 and p.locator('#sheet [data-a=share]').count() == 0, (ed, sb); c.close()
    # 2) 新規登録。入力の確認と、確認メールが必要な設定のときの案内
    cA, A = device(b); A.click('#btnMenu'); assert 'ログインすると' in A.inner_text('#sheet [data-a=account]'); A.click('#sheet [data-a=x]')
    ride(A); assert [s for _, s in local(A)] == [False] and not trips                                   # ログイン前の記録は端末にだけある
    login(A, 'bad', 'password1', 'up'); assert not users; login(A, 'a@example.com', 'short', 'up'); assert not users   # 形のおかしい入力は送らない
    login(A, 'confirm@example.com', 'password1', 'up'); A.wait_for_function("document.querySelector('#dialogBox').innerText.includes('確認のメールを送りました')"); assert A.evaluate('__app.state.account') is None
    login(A, 'a@example.com', 'password1', 'up'); A.wait_for_function("__app.state.account?.email==='a@example.com'"); uidA = users['a@example.com']['id']
    until(lambda: len(live(uidA)) == 1, 'ログイン前の記録がサーバーに送られる'); A.wait_for_function("document.querySelector('#dialogBox').innerText.includes('a@example.com')")
    until(lambda: [s for _, s in local(A)] == [True], '送った記録は送信済みになる')
    row = live(uidA)[0]; assert 'synced' not in row['data'] and row['data']['fare'] == 600 and row['started_at'].startswith('20'), row['data'].keys()
    A.click('#dialogBox [data-a=close]'); ride(A); until(lambda: len(live(uidA)) == 2, '乗車するたびにサーバーへ送る')
    # 3) 別の端末で同じアカウントにログインすると、同じ記録が出る。パスワード違いは日本語で案内
    cB, B = device(b); login(B, 'a@example.com', 'wrongpass'); B.wait_for_function("document.querySelector('#dialogBox').innerText.includes('メールアドレスかパスワードが違います')")
    login(B, 'a@example.com', 'password1'); B.wait_for_function("__app.state.account?.email==='a@example.com'"); until(lambda: len(local(B)) == 2, '別の端末に記録が届く')
    B.click('#dialogBox [data-a=close]'); B.click('#btnMenu'); B.click('#sheet [data-a=report]'); B.wait_for_selector('#sheet .kpi'); assert '2 件' in B.inner_text('#sheet') and '¥1,200' in B.inner_text('#sheet'); B.click('#sheet [data-a=x]')
    # 4) 片方で消すと、もう片方からも消える
    B.click('#btnMenu'); B.click('#sheet [data-a=trips]'); B.locator('#sheet [data-a=open]').first.click(); B.wait_for_selector('#sheet [data-a=del]'); B.click('#sheet [data-a=del]')
    until(lambda: len(live(uidA)) == 1, '削除がサーバーに伝わる'); A.evaluate('__app.sync()'); until(lambda: len(local(A)) == 1, '削除がもう片方の端末に伝わる')
    # 5) 別のアカウントには、ほかの人の記録は出ない。ログアウトすると端末から消える（サーバーには残る）
    cC, C = device(b); login(C, 'c@example.com', 'password2', 'up'); C.wait_for_function("__app.state.account?.email==='c@example.com'"); C.evaluate('__app.sync()'); C.wait_for_timeout(500); assert local(C) == []
    account(B); B.click('#dialogBox [data-a=out]'); B.wait_for_function("document.querySelector('#dialogBox').innerText.includes('ログアウトしました')"); assert local(B) == [] and len(live(uidA)) == 1 and B.evaluate('__app.state.account') is None
    B.reload(); B.wait_for_function('window.__map'); B.wait_for_timeout(500); assert B.evaluate('__app.state.account') is None
    A.reload(); A.wait_for_function("window.__map && __app.state.account?.email==='a@example.com'")   # 開き直してもログインしたまま
    pump[:] = [A]
    # 5.5) 業務記録とお気に入りも同じアカウントの端末で共有される
    A.wait_for_function('__app.state.me'); A.once('dialog', lambda d: d.accept('いつもの駐車場'))
    A.focus('#q'); A.click('#results [data-n=parking]'); A.locator('#results [data-i]').first.click(); A.wait_for_selector('#pinBar:not([hidden])'); A.click('#pinBar [data-a=fav]'); A.wait_for_function("document.querySelector('#pinBar').innerText.includes('★ 登録済み')"); A.click('#pinBar [data-a=x]'); A.click('#btnFollow')
    until(lambda: kv.get((uidA, 'favs'), {}).get('value', [{}])[0].get('name') == 'いつもの駐車場', 'お気に入りがサーバーに送られる')
    A.click('#btnMenu'); A.click('#sheet [data-a=report]'); A.wait_for_selector('#sheet [data-a=sStart]'); A.click('#sheet [data-a=sStart]'); A.wait_for_selector('#odo'); A.fill('#odo', '120000'); A.click('#dialogBox [data-a=ok]')
    until(lambda: any(k.startswith('shift:') and r['value']['start']['odo'] == 120000 for (o, k), r in kv.items() if o == uidA), '業務記録がサーバーに送られる')
    A.click('#sheet [data-a=sEdit]'); A.wait_for_selector('#e_dr'); A.fill('#e_dr', '山田太郎'); A.click('#dialogBox [data-a=ok]'); until(lambda: kv.get((uidA, 'report'), {}).get('value', {}).get('driver') == '山田太郎', '記載事項がサーバーに送られる'); A.click('#sheet [data-a=x]')
    cD, D = device(b); D.once('dialog', lambda d: d.accept('自分だけの場所'))                                        # 別の端末：ログイン前に付けたお気に入りは、ログインしたときに合流する…のではなく、サーバーに同じ名前のデータがあればサーバー側が使われる
    login(D, 'a@example.com', 'password1'); D.wait_for_function("__app.state.account?.email==='a@example.com'"); pump[:] = [D]
    until(lambda: D.evaluate("__app.state.favs.length===1 && __app.state.favs[0].name==='いつもの駐車場' && Object.values(__app.state.shifts).some(s=>s.start?.odo===120000)"), '別の端末にお気に入りと業務記録が届く')
    D.click('#dialogBox [data-a=close]'); D.click('#btnMenu'); D.click('#sheet [data-a=report]'); D.wait_for_selector('#sheet .shift'); assert '距離計 120,000km' in D.inner_text('#sheet .shift') and '山田太郎' in D.inner_text('#sheet .shift'); D.click('#sheet [data-a=x]')
    D.focus('#q'); D.wait_for_selector('#results .favrow'); D.click('#results [data-fx="0"]'); until(lambda: kv[(uidA, 'favs')]['value'] == [], '別の端末での変更がサーバーに届く')
    pump[:] = [A]; A.evaluate('__app.sync()'); until(lambda: A.evaluate('__app.state.favs.length') == 0, '変更がもう片方の端末に届く')
    account(D); D.click('#dialogBox [data-a=out]'); D.wait_for_function("document.querySelector('#dialogBox').innerText.includes('ログアウトしました')"); assert D.evaluate("[__app.state.favs.length, Object.keys(__app.state.shifts).length]") == [0, 0]; cD.close()
    # データベースが古く、業務記録用の表がまだ無いときは、乗車記録の同期は続けたまま、その旨を表示する
    KV_MISSING[0] = True; A.evaluate('__app.sync()'); until(lambda: A.evaluate('!!__app.state.kvErr && !__app.state.syncErr'), '表が無いときの扱い'); account(A); assert '業務記録とお気に入りは同期できていません' in A.inner_text('#dialogBox'); A.click('#dialogBox [data-a=close]')
    KV_MISSING[0] = False; A.evaluate('__app.sync()'); until(lambda: A.evaluate('!__app.state.kvErr'), '表ができれば同期に戻る')
    # 6) 位置情報の共有：ログインしていないと使えない。リンクを作ると、開いた人が現在地を見られる
    B.click('#btnMenu'); B.click('#sheet [data-a=share]'); assert 'ログインが必要' in B.inner_text('#dialogBox'); cB.close()
    A.wait_for_function('__app.state.me'); A.click('#btnMenu'); A.click('#sheet [data-a=share]'); A.click('#shHours [data-h="3"]'); A.click('#dialogBox [data-a=start]'); A.wait_for_selector('#shUrl')
    link = A.input_value('#shUrl'); tok = parse_qs(urlparse(link).query)['t'][0]; s = shares[tok]
    assert re.fullmatch(r'[0-9a-f]{32}', tok) and link.startswith(URL + 'share.html?t=') and abs(s['lat'] - START[0]) < .01 and s['status'] == 'vacant' and s['user_id'] == uidA
    assert 3 * 3600 - 60 < time.mktime(time.strptime(s['expires_at'][:19], '%Y-%m-%dT%H:%M:%S')) - time.mktime(time.gmtime()) < 3 * 3600 + 60
    assert A.evaluate("document.body.classList.contains('sharing')"); A.screenshot(path='/tmp/sim_share.png'); A.click('#dialogBox [data-a=close]')
    cV, V = b.new_context(timezone_id=DAY_TZ, viewport={'width': 390, 'height': 844}, locale='ja-JP'), None; cV.route(SB + '/**', handle); cV.route('**/tile.openstreetmap.org/**', lambda r: r.fulfill(status=204, body=''))
    V = cV.new_page(); V.add_init_script(f"window.__SB = {{ url: '{SB}', key: 'sb_publishable_test' }};"); V.on('pageerror', lambda e: errors.append('share: ' + str(e)))
    V.goto(link); V.wait_for_selector('#bar:not([hidden])'); print('view:', V.inner_text('#bar').replace('\n', ' | '), V.locator('.car').count()); assert V.inner_text('#st') == '空車' and 'まで' in V.inner_text('#until') and V.locator('.car').count() == 1 and '現在地' in V.inner_text('#when')
    A.click('#meter [data-m=occupied]'); until(lambda: shares[tok]['status'] == 'occupied', 'メーターを押すとすぐ共有先に伝わる'); V.reload(); V.wait_for_selector('#bar:not([hidden])'); assert V.inner_text('#st') == '実車'; V.screenshot(path='/tmp/sim_share_view.png')
    A.click('#meter [data-m=vacant]'); A.wait_for_function("__app.state.meter==='vacant'")
    # 7) 共有を停止すると、リンクは使えなくなる。でたらめなリンクも見られない
    A.reload(); A.wait_for_function("window.__map && __app.state.share"); A.click('#btnMenu'); assert '共有中' in A.inner_text('#sheet [data-a=share]'); A.click('#sheet [data-a=share]'); A.wait_for_selector('#shUrl'); A.click('#dialogBox [data-a=stop]')
    until(lambda: tok not in shares, '停止でサーバーから消える'); assert not A.evaluate("document.body.classList.contains('sharing')")
    V.reload(); V.wait_for_function("document.querySelector('#msg').innerText.includes('無効か、期限が切れています')"); assert V.locator('#bar').is_hidden()
    V.goto(URL + 'share.html?t=' + '0' * 32); V.wait_for_function("document.querySelector('#msg').innerText.includes('無効か、期限が切れています')"); V.goto(URL + 'share.html?t=abc'); V.wait_for_function("document.querySelector('#msg').innerText.includes('無効')")
    # 8) 期限が切れた共有は見られず、アプリ側も自動で終了する
    A.click('#btnMenu'); A.click('#sheet [data-a=share]'); A.click('#dialogBox [data-a=start]'); A.wait_for_selector('#shUrl'); tok2 = parse_qs(urlparse(A.input_value('#shUrl')).query)['t'][0]; A.click('#dialogBox [data-a=close]')
    shares[tok2]['expires_at'] = '2020-01-01T00:00:00+00:00'; V.goto(URL + 'share.html?t=' + tok2); V.wait_for_function("document.querySelector('#msg').innerText.includes('無効か、期限が切れています')")
    A.evaluate("(()=>{const s=JSON.parse(localStorage.getItem('taxisim.share'));s.exp=Date.now()-1000;localStorage.setItem('taxisim.share',JSON.stringify(s))})()"); A.reload(); A.wait_for_function('window.__map && __app.state.me')
    A.evaluate('__app.onPos({lat:%f,lng:%f,acc:5,t:Date.now()})' % START); A.wait_for_function("!__app.state.share && !document.body.classList.contains('sharing')")
    # 9) 課金が有効なとき：有料版は、ログインして契約した人だけ。?edition=pro や「版の切り替え」では有料版にならない
    cF = b.new_context(timezone_id=DAY_TZ, viewport={'width': 390, 'height': 844}, geolocation={'latitude': START[0], 'longitude': START[1], 'accuracy': 8}, permissions=['geolocation'], locale='ja-JP')
    cF.route(SB + '/**', handle); cF.route('**/.netlify/functions/*', fn); cF.route('**/js/config.js', lambda r: r.fulfill(status=200, content_type='application/javascript', body=CONFIG_BILLING))
    F = cF.new_page(); F.add_init_script(path=os.path.join(ROOT, 'tests', 'stub.js')); F.add_init_script(f"window.__SB = {{ url: '{SB}', key: 'sb_publishable_test' }};")
    F.on('pageerror', lambda e: errors.append('billing: ' + str(e))); F.on('console', lambda m: errors.append('billing: ' + m.text) if m.type == 'error' and 'Failed to load resource' not in m.text else None)
    F.goto(URL + '?edition=pro'); F.wait_for_function('window.__map && __app.state.me'); pump[:] = [F]
    assert F.evaluate('__app.state.pro') is False and F.evaluate('__app.edition') == 'free'
    F.click('#btnMenu'); t = F.inner_text('#sheet'); assert '有料版・アカウント' in t and '月額 700 円' in t and F.locator('#sheet [data-a=report]').count() == 0 and F.locator('#sheet [data-a=share]').count() == 0
    F.click('#sheet [data-a=set]'); assert '版の切り替え' not in F.inner_text('#dialogBox'); F.click('#dialogBox [data-a=close]')
    ride(F); account(F); assert '申し込みには、アカウントの登録が必要' in F.inner_text('#dialogBox')
    F.fill('#aMail', 'f@example.com'); F.fill('#aPw', 'password3'); F.click('#dialogBox [data-a=up]'); F.wait_for_function("__app.state.account?.email==='f@example.com'"); uidF = users['f@example.com']['id']
    F.wait_for_function("document.querySelector('#dialogBox').innerText.includes('無料版をご利用中')"); assert F.locator('#dialogBox [data-a=buy]').count() == 1 and F.locator('#dialogBox [data-a=sync]').count() == 0 and F.locator('#dialogBox [data-a=portal]').count() == 0
    F.wait_for_timeout(600); assert live(uidF) == [] and F.evaluate('__app.state.sub.status') == 'none'                              # 無料版のあいだは、記録をサーバーに送らない
    F.screenshot(path='/tmp/sim_plan_free.png'); F.click('#dialogBox [data-a=buy]')                                                    # 申し込み → 支払い画面 → 戻ってくる
    F.wait_for_function("window.__app && __app.state.pro === true", timeout=20000); F.wait_for_function('window.__map && __app.state.me'); assert 'paid' not in F.url and F.evaluate('__app.edition') == 'pro'
    until(lambda: len(live(uidF)) == 1, '有料版になると、無料版のときの記録もサーバーに送られる')
    F.click('#btnMenu'); assert F.locator('#sheet [data-a=report]').count() == 1 and F.locator('#sheet [data-a=share]').count() == 1; F.click('#sheet [data-a=account]'); F.wait_for_selector('#dialogBox [data-a=portal]')
    t = F.inner_text('#dialogBox'); assert '有料版（月額 700 円（税込））' in t and '次回の更新日：2027年1/23' in t and F.locator('#dialogBox [data-a=buy]').count() == 0, t; F.screenshot(path='/tmp/sim_plan_pro.png')
    F.click('#dialogBox [data-a=portal]'); F.wait_for_url('**/?portal=1'); F.wait_for_function('window.__map && __app.state.pro === true')         # 支払いと解約の管理画面へ
    subs[uidF]['cancel_at_period_end'] = True; F.evaluate('__app.refreshSub()'); account(F); F.wait_for_function("document.querySelector('#dialogBox').innerText.includes('解約の手続き済みです。2027年1/23 まで使えます')"); F.click('#dialogBox [data-a=close]')
    assert F.evaluate('__app.state.pro') is True                                                                                       # 解約しても、期間の終わりまでは有料版
    subs[uidF]['status'] = 'canceled'; F.evaluate('__app.refreshSub()'); F.wait_for_function("window.__app && __app.state.pro === false", timeout=15000); F.wait_for_function('window.__map')
    F.click('#btnMenu'); assert F.locator('#sheet [data-a=report]').count() == 0 and len(local(F)) == 1; F.click('#sheet [data-a=x]')   # 期間が終わると無料版に戻る。端末の記録は消えない
    subs[uidF] = {'status': 'active', 'current_period_end': '2027-02-23T00:00:00+00:00', 'cancel_at_period_end': False}; F.evaluate('__app.refreshSub()'); F.wait_for_function("window.__app && __app.state.pro === true", timeout=15000); F.wait_for_function('window.__map')
    account(F); F.click('#dialogBox [data-a=out]'); F.wait_for_function("window.__app && __app.state.pro === false && !__app.state.account", timeout=15000)   # ログアウトすると無料版に戻る
    b.close()
print('cloud OK'); print('ERRORS:', errors or 'none')
assert not errors
