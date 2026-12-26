import * as L from './logic.js';
import { IC_SECTIONS } from './ic.js';
import { EDITION, MAPS_KEY, SUPABASE_URL, SUPABASE_KEY, BILLING, PRICE_LABEL } from './config.js';

// ============ 共通 ============
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ls = {
  get(k, d) { try { const v = localStorage.getItem('taxisim.' + k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('taxisim.' + k, JSON.stringify(v)); } catch (e) { console.warn('保存失敗', e); } },
};
const db = (() => { // 走行ルートは容量が大きいので IndexedDB に置く
  let p;
  const open = () => p ||= new Promise((res, rej) => {
    const r = indexedDB.open('taxi-simulator', 1);
    r.onupgradeneeded = () => { r.result.createObjectStore('trips', { keyPath: 'id' }); };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
  const tx = async (s, mode, fn) => { const d = await open(); return new Promise((res, rej) => { const t = d.transaction(s, mode); const q = fn(t.objectStore(s)); t.oncomplete = () => res(q?.result); t.onerror = () => rej(t.error); }); };
  return { put: (s, v) => tx(s, 'readwrite', o => o.put(v)), all: s => tx(s, 'readonly', o => o.getAll()), del: (s, id) => tx(s, 'readwrite', o => o.delete(id)) };
})();

const cfg = Object.assign({ key: '', mapId: '', avoidTolls: false, avoidHighways: false, voice: true, legend: true, ic: false, traffic: false, icEdit: false, dayStart: 0, fare: { preset: 'osaka', custom: {}, pickup: null }, report: { company: '', driver: '', car: '' }, pay: { rate: '', taxEx: true, appFee: '' } }, ls.get('cfg', {}));
let FC = L.fareConfig(cfg.fare); // いま使っている料金表（地域や自由設定で変わる）
const saveCfg = () => ls.set('cfg', cfg);
// 一般向け（無料版）では、配車記録・探索ナビ・高速 IC ハイライトなどドライバー向けの機能を出さない
// 課金の仕組みができるまでの仮の方法として、URL に ?edition=pro を付けて開くと有料版の機能が使える（?edition=free で戻る）。
const askedEdition = new URLSearchParams(location.search).get('edition');
if (askedEdition === 'pro' || askedEdition === 'free') ls.set('edition', askedEdition);
// 課金が有効なとき（BILLING）は、契約が有効な人だけが有料版。契約状態はログインのたびにサーバーで確かめ、端末に控えておく（電波が無くても使えるように）。
const subActive = s => !!s && ['active', 'trialing', 'past_due'].includes(s.status) && (!s.until || Date.now() < s.until + 3 * 86400e3);
const PRO = BILLING ? subActive(ls.get('sub', null)) : (ls.get('edition', null) || EDITION) === 'pro';
const mapsKey = () => MAPS_KEY || cfg.key;
// 有料版のサーバー連携（ログイン・記録のサーバー保存・位置共有）は、サーバーの設定が入っているときだけ出す
const SB = window.__SB || { url: SUPABASE_URL, key: SUPABASE_KEY };
const CLOUD = (PRO || BILLING) && !!(SB.url && SB.key); // 課金が有効なときは、申し込みのために無料版でもログインできる
let records = ls.get('records', []);
const saveRecords = () => ls.set('records', records);

let G, map, me = null, heading = 0, follow = true, pickResolve = null;
const ll = x => typeof x.lat === 'function' ? { lat: x.lat(), lng: x.lng() } : { lat: x.lat, lng: x.lng };
const hm = t => new Date(t).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' });
const hms = t => new Date(t).toLocaleTimeString('ja-JP');
const md = t => { const d = new Date(t); return `${d.getMonth() + 1}/${d.getDate()}`; };

// タブレット横向きでは画面類を左側に出すので、地図の表示範囲もそれを避ける
const wide = () => matchMedia('(orientation:landscape) and (min-width:900px) and (min-height:540px)').matches;
const viewPad = bottom => wide() ? { top: 90, bottom: 40, left: 480, right: 210 } : { top: 150, bottom, left: 40, right: 40 };
let toastTm;
function toast(msg, ms = 2600) { const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastTm); toastTm = setTimeout(() => t.hidden = true, ms); }
function dialog(html, handlers = {}) {
  const b = $('#dialogBox'); b.innerHTML = html; $('#dialog').hidden = false;
  b.onclick = e => { const t = e.target.closest('[data-a]'); if (t) (handlers[t.dataset.a] || (t.dataset.a === 'close' ? closeDialog : null))?.(t); };
  return b;
}
const closeDialog = () => { $('#dialog').hidden = true; $('#dialogBox').innerHTML = ''; };
let sheetClose = null;
function sheet(title, html, handlers = {}, onClose = null, small = false) {
  const s = $('#sheet'); closeSheet();
  s.className = 'sheet' + (small ? ' small' : '');
  s.innerHTML = `<h2><span>${title}</span><button data-a="x">✕</button></h2>${html}`; s.hidden = false; sheetClose = onClose; updateCross();
  s.onclick = e => { const t = e.target.closest('[data-a]'); if (!t) return; if (t.dataset.a === 'x') closeSheet(); else handlers[t.dataset.a]?.(t); };
  return s;
}
function closeSheet() { const f = sheetClose; sheetClose = null; $('#sheet').hidden = true; f?.(); updateCross(); }
function download(name, data, type = 'text/plain') {
  const a = document.createElement('a'); a.href = URL.createObjectURL(data instanceof Blob ? data : new Blob([data], { type })); a.download = name;
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
let wl; async function wake() { try { wl = await navigator.wakeLock?.request('screen'); } catch { } } // 画面を消さない
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') wake(); });
document.addEventListener('click', wake, { once: true });
function speak(text) {
  if (!cfg.voice || !window.speechSynthesis) return;
  try { speechSynthesis.cancel(); const u = new SpeechSynthesisUtterance(text); u.lang = 'ja-JP'; u.rate = 1.05; speechSynthesis.speak(u); } catch { }
}

// ============ 初期設定と地図の読み込み ============
function showSetup(msg = '') {
  dialog(`<h2>初期設定</h2>${msg ? `<p style="color:#c62828">${esc(msg)}</p>` : ''}
    <p style="font-size:14px;color:#555">Google Maps の API キーを入力してください。この端末だけに保存され、次回からは不要です。</p>
    <label>Google Maps API キー</label><input id="sKey" type="text" value="${esc(cfg.key)}" autocapitalize="off" autocomplete="off">
    <label>マップ ID（任意・空欄で可）</label><input id="sMap" type="text" value="${esc(cfg.mapId)}" autocapitalize="off">
    <div class="actions"><button class="btn orange" data-a="ok">保存して開始</button></div>`, {
    ok() { cfg.key = $('#sKey').value.trim(); cfg.mapId = $('#sMap').value.trim(); if (!cfg.key) return toast('API キーを入力してください'); saveCfg(); location.reload(); },
  });
}
function loadMaps(key) {
  if (window.google?.maps) return Promise.resolve();
  return new Promise((res, rej) => {
    window.__gmReady = res;
    window.gm_authFailure = () => showSetup('API キーが無効か、このサイトからの利用が許可されていません。');
    const s = document.createElement('script');
    s.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(key)}&v=weekly&language=ja&region=JP&libraries=geometry,places&loading=async&callback=__gmReady`;
    s.onerror = () => rej(new Error('地図を読み込めませんでした'));
    document.head.append(s);
  });
}
// 設定リンク：URL に ?key=… を付けて開くと、API キーを端末に保存する。保存後は URL から消す。
function applySetupLink() {
  const q = new URLSearchParams(location.search); let changed = false;
  const v = (q.get('key') || '').trim(); if (v) { cfg.key = v; changed = true; }
  if (q.has('edition')) changed = true;
  if (changed) { saveCfg(); history.replaceState(null, '', location.pathname); }
}
async function boot() {
  applySetupLink();
  if (!mapsKey() && !window.google?.maps) return showSetup();
  try { await loadMaps(mapsKey()); } catch (e) { return showSetup(e.message); }
  G = google.maps;
  map = new G.Map($('#map'), {
    center: ls.get('last', { lat: 34.6975, lng: 135.4868 }), zoom: 16, mapId: cfg.mapId || 'DEMO_MAP_ID',
    renderingType: G.RenderingType?.VECTOR, disableDefaultUI: true, gestureHandling: 'greedy', clickableIcons: false,
  });
  initUi(); startGeo(); renderRecords(); if (PRO && cfg.ic) drawIc(); if (cfg.traffic) setTraffic(true);
  restoreTrip(); setInterval(meterTick, 1000); initCloud();
}

// ============ 現在地 ============
let meMarker, accCircle;
const toP = g => ({ lat: g.coords.latitude, lng: g.coords.longitude, acc: g.coords.accuracy, spd: g.coords.speed, hdg: g.coords.heading, t: Date.now() });
function startGeo() {
  if (!navigator.geolocation) return toast('この端末では位置情報が使えません');
  navigator.geolocation.watchPosition(g => onPos(toP(g)), e => { if (e.code === 1) toast('位置情報の利用を許可してください', 5000); }, { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 });
}
function onPos(p) {
  if (p.spd > 1.5 && Number.isFinite(p.hdg)) heading = p.hdg;
  else if (me && L.haversine(me, p) > 6) heading = L.bearing(me, p);
  me = p; ls.set('last', { lat: p.lat, lng: p.lng });
  const icon = { path: G.SymbolPath.FORWARD_CLOSED_ARROW, scale: 6, fillColor: '#1e88e5', fillOpacity: 1, strokeColor: '#fff', strokeWeight: 2, rotation: heading - (map.getHeading?.() || 0) };
  if (!meMarker) {
    meMarker = new G.Marker({ map, position: p, icon, zIndex: 999, clickable: false });
    accCircle = new G.Circle({ map, center: p, radius: p.acc || 0, strokeWeight: 0, fillColor: '#1e88e5', fillOpacity: .12, clickable: false });
    map.setCenter(p);
  } else { meMarker.setPosition(p); meMarker.setIcon(icon); accCircle.setCenter(p); accCircle.setRadius(Math.min(p.acc || 0, 200)); }
  if (meter === 'occupied') { L.fareFix(fare, p, FC); trackTrip(p); updateFare(); }
  if (nav) navUpdate(p); else if (follow) map.panTo(p);
  updateCross(); shareTick();
}
// ボタンを押した瞬間の、できるだけ正確な位置を取る（精度 15m 以内が出るか最長 6 秒待つ）
function preciseFix(ms = 6000, want = 15) {
  return new Promise(res => {
    // 新しい測位が来なければ、直近に取れていた位置を使う（Wi-Fi 測位のパソコンなどは位置が更新されないため）
    let best = me;
    if (best && Date.now() - best.t < 3000 && best.acc <= want || !navigator.geolocation) return res(best);
    let id; const done = () => { navigator.geolocation.clearWatch(id); clearTimeout(tm); res(best); };
    const tm = setTimeout(done, ms);
    id = navigator.geolocation.watchPosition(g => { const p = toP(g); if (!best || p.acc <= best.acc || p.t - best.t > 3000) best = p; if (p.acc <= want) done(); }, () => { }, { enableHighAccuracy: true, maximumAge: 0 });
  });
}
// 住所の問い合わせは有料なので、同じ場所（約 10m 四方）は端末に覚えておいて使い回す
const geoCache = new Map(Object.entries(ls.get('geo', {})));
async function revGeo(p) {
  const k = `${p.lat.toFixed(4)},${p.lng.toFixed(4)}`; if (geoCache.has(k)) return geoCache.get(k);
  try {
    const { results } = await new G.Geocoder().geocode({ location: { lat: p.lat, lng: p.lng }, language: 'ja' }), a = cleanAddr(results[0]?.formatted_address);
    if (a) { geoCache.set(k, a); while (geoCache.size > 300) geoCache.delete(geoCache.keys().next().value); ls.set('geo', Object.fromEntries(geoCache)); }
    return a;
  } catch { return ''; }
}
// 乗車・降車の住所は記録時には問い合わせず、画面で見るときや CSV に出すときに、まだ無い分だけ取得して保存する
async function fillAddr(list) {
  let n = 0;
  for (const t of list) {
    if (!t?.start || !t.end || (t.start.address && t.end.address)) continue;
    const [a, b] = await Promise.all([t.start.address || revGeo(t.start), t.end.address || revGeo(t.end)]);
    if (a || b) { t.start.address = a; t.end.address = b; await saveTrip(t); n++; }
  }
  return n;
}
const needAddr = list => list.some(t => !t.start.address || !t.end.address);
const cleanAddr = a => String(a || '').replace(/^日本、\s*/, '').replace(/〒\d{3}-\d{4}\s*/, '');

// ============ メーター：空車・実車・迎車・支払 と料金、走行ルートの記録 ============
let trip = null, tripLine = null, tripOverlays = [];
let meter = 'vacant', meterBusy = false, fare = L.newFare(), lastAsk = 0;
const saveActive = () => ls.set('active', { meter, fare, trip });
const mmss = sec => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;
function updateFare() {
  $('#fare').className = 'fare ' + meter;
  $('#fState').textContent = { vacant: '空車', occupied: '実車', pay: '合計', pickup: '迎車' }[meter];
  $('#fPick').hidden = !fare.pickup;
  const total = L.fareTotal(fare, FC), fixed = meter === 'pay' && fare.actual != null;
  $('#fAmount').textContent = L.yen(fixed ? fare.actual : total);
  $('#fFix').hidden = !(PRO && meter === 'pay');
  $('#fDist').textContent = (fare.dist / 1000).toFixed(1) + 'km';
  $('#fTime').textContent = mmss(fare.runSec);
  $('#fNote').textContent = fixed ? `修正済み（アプリの計算 ${L.yen(total)}）${fare.payMethod ? '・' + fare.payMethod : ''}` : meter === 'pay' && fare.payMethod && !fare.pickup ? fare.payMethod : meter === 'pay' && fare.pickup ? `運賃 ${L.yen(L.fareMeter(fare, FC))} ＋ 迎車 ${L.yen(FC.pickup)}`
    : meter === 'occupied' ? `次の加算まで ${Math.max(1, Math.round(L.fareToNext(fare, FC) / (L.isNight(Date.now(), FC) ? 1 + FC.nightPct / 100 : 1)))}m${L.isNight(Date.now(), FC) ? `・深夜早朝 ${FC.nightPct}% 増` : ''}` : meter === 'pay' && fare.night ? '深夜早朝割増を含む' : '';
}
function setStatusUi() {
  document.querySelectorAll('#meter [data-m]').forEach(b => b.classList.toggle('on', b.dataset.m === meter || (b.dataset.m === 'pickup' && fare.pickup)));
  updateFare(); shareTick(true);
}
function restoreTrip() { // 途中で画面を閉じても、メーターの状態と走行ルートを引き継ぐ
  const a = ls.get('active', null);
  if (a && ['vacant', 'occupied', 'pay', 'pickup'].includes(a.meter)) { meter = a.meter; fare = Object.assign(L.newFare(), a.fare); trip = a.trip || null; }
  if (trip) tripLine = new G.Polyline({ map, path: trip.pts, strokeColor: '#fb8c00', strokeWeight: 5, strokeOpacity: .9 });
  setStatusUi();
}
async function measure() {
  toast('位置を測定中…', 6500);
  const fix = await preciseFix();
  if (!fix) { toast('現在地が取得できません。位置情報の許可を確認してください', 5000); return null; }
  return { ...fix, t: Date.now() }; // 記録する時刻は、位置が測られた時刻ではなくボタンを押した時刻にする
}
const pt = f => ({ lat: f.lat, lng: f.lng, acc: f.acc, t: f.t });
// 1 秒ごと：停車中も時間で料金を進める。画面を消していた等で測位が途切れたら、測位を取り直して空白ぶんを精算する。
function meterTick() {
  if (meter !== 'occupied') return;
  const now = Date.now(); L.fareTick(fare, now, FC);
  if (now - fare.lastT > 15000 && now - lastAsk > 8000 && navigator.geolocation) {
    lastAsk = now;
    navigator.geolocation.getCurrentPosition(g => onPos(toP(g)), () => { if (meter === 'occupied') L.fareTick(fare, Date.now(), FC, true); }, { enableHighAccuracy: true, maximumAge: 0, timeout: 7000 });
  }
  if (Math.floor(now / 1000) % 15 === 0) saveActive();
  updateFare();
}
async function finishTrip() { // 乗車 1 件を保存する（走行ルート、運賃、乗車区分）
  const t = trip; if (!t) return;
  t.events = L.detectTurns(t.pts); t.dist = L.pathDistance(t.pts);
  t.fareEst = L.fareTotal(fare, FC); t.fare = fare.actual ?? t.fareEst; t.payMethod = fare.payMethod || ''; t.fareMeter = L.fareMeter(fare, FC); t.fareRule = FC.name; t.pickup = fare.pickup; t.category = fare.pickup ? 'app' : 'street';
  t.meterDist = fare.dist; t.runSec = fare.runSec; t.slowSec = fare.slowSec;
  await saveTrip(t);
}
async function pressMeter(to) {
  if (meterBusy) return;
  if (to === 'pickup') { // 迎車＝アプリ配車。実車の前でも後でも押せる。料金は 1 回だけ。支払のあとは何も起こらない
    if (meter === 'pay' || fare.pickup) return;
    fare.pickup = true; if (meter === 'vacant') meter = 'pickup';
    saveActive(); setStatusUi(); return toast(`迎車料金 ${L.yen(FC.pickup)} を加算しました`);
  }
  if (to === meter) return;
  if (to === 'pay' && meter !== 'occupied') return toast('「支払」は実車のときに押してください');
  meterBusy = true; $('#meter').classList.add('busy');
  try {
    if (to === 'occupied' && meter === 'pay') {          // 支払のあとの実車：止めた時点の料金から加算を再開
      const now = Date.now(); fare.lastT = now;
      if (me) { fare.lastPos = { lat: me.lat, lng: me.lng }; trip.pts.push({ lat: me.lat, lng: me.lng, acc: me.acc, t: now }); tripLine?.getPath().push(new G.LatLng(me.lat, me.lng)); }
      trip.end = null; delete fare.actual; delete fare.payMethod; toast('料金の加算を再開しました');
    } else if (to === 'occupied') {                      // 実車：ルートの記録と料金の加算を始める
      const fix = await measure(); if (!fix) return;
      trip = { id: 't' + Date.now(), start: { ...fix, address: '' }, pts: [pt(fix)], end: null };
      tripLine = new G.Polyline({ map, path: [fix], strokeColor: '#fb8c00', strokeWeight: 5, strokeOpacity: .9 });
      fare.started = true; fare.lastT = fix.t; fare.lastPos = { lat: fix.lat, lng: fix.lng };
    } else if (meter === 'occupied') {                   // 実車から 支払／空車：加算を止めて降車地点を記録
      const fix = await measure(); if (!fix) return;
      L.fareTick(fare, fix.t, FC, true);
      trip.pts.push(pt(fix)); trip.end = { ...fix, address: '' };
    }
    if (to === 'pay') toast(`合計 ${L.yen(L.fareTotal(fare, FC))}（${(fare.dist / 1000).toFixed(1)}km）`, 5000);
    if (to === 'vacant') {                               // 空車：乗車を保存して、料金・距離・迎車を初期状態に戻す
      if (trip?.end) await finishTrip();
      trip = null; tripLine?.setMap(null); tripLine = null; fare = L.newFare();
    }
    meter = to; saveActive(); setStatusUi();
  } finally { meterBusy = false; $('#meter').classList.remove('busy'); }
}
// 金額と決済方法の入力。車載メーターの金額と違ったときに、実際に受け取った合計へ直す
function fareDialog({ amount, est, method }, save) {
  dialog(`<h2>金額と決済方法</h2><p style="font-size:14px;color:#555">アプリの計算は ${L.yen(est)} です。車載メーターの金額と違うときは、実際の合計を入れてください。</p>
    <label>実際の合計（円）</label><input type="number" id="fxAmt" inputmode="numeric" value="${amount}">
    <label>決済方法</label><div class="tags" id="fxPay">${L.PAY_METHODS.map(m => `<button data-p="${m}" class="${m === method ? 'on' : ''}">${m}</button>`).join('')}</div>
    <div class="actions" style="justify-content:flex-start"><button class="txt" data-a="reset">アプリの計算に戻す</button></div>
    <div class="actions"><button class="txt" data-a="close">キャンセル</button><button class="btn blue" style="flex:none" data-a="ok">保存</button></div>`, {
    ok() {
      const v = $('#fxAmt').value.trim(), n = Math.round(+v); if (v === '' || !Number.isFinite(n) || n < 0 || n > 1000000) return toast('金額を数字で入れてください', 4000);
      const method = $('#fxPay .on')?.dataset.p || ''; closeDialog(); save({ amount: n, method });
    },
    reset() { const method = $('#fxPay .on')?.dataset.p || ''; closeDialog(); save({ amount: null, method }); },
  });
  $('#fxPay').onclick = e => { const b = e.target.closest('[data-p]'); if (b) document.querySelectorAll('#fxPay [data-p]').forEach(x => x.classList.toggle('on', x === b && !b.classList.contains('on'))); };
}
function fixActiveFare() {
  const est = L.fareTotal(fare, FC);
  fareDialog({ amount: fare.actual ?? est, est, method: fare.payMethod || '' }, r => { fare.actual = r.amount == null || r.amount === est ? null : r.amount; fare.payMethod = r.method; saveActive(); updateFare(); });
}
function trackTrip(p) {
  if (!trip || !L.acceptPoint(trip.pts[trip.pts.length - 1], p)) return;
  trip.pts.push({ lat: p.lat, lng: p.lng, acc: p.acc, t: p.t }); tripLine?.getPath().push(new G.LatLng(p.lat, p.lng));
  if (trip.pts.length % 10 === 0) saveActive();
}
function clearTripOverlays() { tripOverlays.forEach(o => o.setMap(null)); tripOverlays = []; }
function drawLog(t, color = '#fb8c00') { // 走行ルートと通過時刻のマーカーを地図に描く
  clearTripOverlays(); const iw = new G.InfoWindow();
  tripOverlays.push(new G.Polyline({ map, path: t.pts, strokeColor: color, strokeWeight: 5, strokeOpacity: .9 }));
  const mk = (pos, label, text, c) => {
    const m = new G.Marker({ map, position: pos, label: label ? { text: label, color: '#fff', fontWeight: '700' } : undefined, icon: { path: G.SymbolPath.CIRCLE, scale: label ? 11 : 5, fillColor: c, fillOpacity: 1, strokeColor: '#fff', strokeWeight: 2 }, zIndex: label ? 50 : 40 });
    m.addListener('click', () => { iw.setContent(`<b>${esc(text)}</b>`); iw.open({ map, anchor: m }); }); tripOverlays.push(m);
  };
  mk(t.pts[0], '乗', `${hms(t.pts[0].t)} 開始`, '#43a047');
  (t.events || []).forEach(e => mk(e, '', `${hms(e.t)} ${e.dir}`, '#333'));
  const last = t.pts[t.pts.length - 1]; mk(last, '降', `${hms(last.t)} 終了`, '#e53935');
  const bd = new G.LatLngBounds(); t.pts.forEach(p => bd.extend(p)); follow = false; setFollowUi(); map.fitBounds(bd, viewPad(260));
}
const showAddr = (t, a, b) => { if (needAddr([t])) fillAddr([t]).then(() => { const x = $(a), y = $(b); if (x && y) { x.textContent = t.start.address; y.textContent = t.end.address; } }); };
function showTrip(t) {
  drawLog(t);
  const ev = (t.events || []).map(e => `<div><small>${hms(e.t)}</small>　${e.dir}</div>`).join('');
  sheet('乗車記録', `<div class="list"><div><b>乗車 ${hms(t.start.t)}</b><small><span id="adS">${esc(t.start.address)}</span>（精度 約${Math.round(t.start.acc || 0)}m）</small></div>
    <div><b>降車 ${hms(t.end.t)}</b><small><span id="adE">${esc(t.end.address)}</span>（精度 約${Math.round(t.end.acc || 0)}m）</small></div>
    <div><b>${t.fare != null ? `${L.yen(t.fare)}　` : ''}${L.fmtDist(t.meterDist ?? t.dist ?? 0)}・${L.fmtDur((t.end.t - t.start.t) / 1000)}</b>${t.fare != null ? `<small>${t.pickup ? `アプリ配車（運賃 ${L.yen(L.fareParts(t).meter)} ＋ 迎車 ${L.yen(L.fareParts(t).pickup)}）` : '手上げ'}${t.payMethod ? '・' + esc(t.payMethod) : ''}${L.fareParts(t).edited ? `・金額を修正済み（アプリの計算 ${L.yen(t.fareEst)}）` : ''}</small>` : ''}<small>曲がり角 ${(t.events || []).length} か所（地図の点をタップすると通過時刻）</small></div>${ev ? `<div>${ev}</div>` : ''}</div>
    ${PRO && t.fare != null ? '<div class="row"><button class="btn" data-a="fix">金額・決済を直す</button></div>' : ''}
    <div class="row"><button class="btn" data-a="csv">CSV で保存</button><button class="btn red" data-a="del">削除</button></div>`, {
    fix() { fareDialog({ amount: t.fare, est: t.fareEst ?? t.fare, method: t.payMethod || '' }, async r => { if (t.fareEst == null) t.fareEst = t.fare; t.fare = r.amount ?? t.fareEst; t.payMethod = r.method; await saveTrip(t); showTrip(t); toast('保存しました'); }); },
    csv() { download(`trip_${t.id}.csv`, '時刻,緯度,経度,精度m\n' + t.pts.map(p => `${new Date(p.t).toISOString()},${p.lat},${p.lng},${Math.round(p.acc || 0)}`).join('\n'), 'text/csv'); },
    async del() { await db.del('trips', t.id); if (CLOUD) { ls.set('tomb', [...ls.get('tomb', []), t.id]); syncTrips(); } closeSheet(); toast('削除しました'); },
  }, clearTripOverlays, true);
  showAddr(t, '#adS', '#adE');
}
async function showTripList() {
  const all = (await db.all('trips')).sort((a, b) => b.start.t - a.start.t);
  sheet('乗車記録（走行ルート）', all.length ? `<div class="list">${all.map(t => `<button data-a="open" data-id="${t.id}"><b>${md(t.start.t)} ${hm(t.start.t)} → ${hm(t.end.t)}　${t.fare != null ? L.yen(t.fare) + '　' : ''}${L.fmtDist(t.meterDist ?? t.dist ?? 0)}</b><small>${esc(t.start.address)} → ${esc(t.end.address)}</small></button>`).join('')}</div>` : '<p>まだ記録がありません。「実車」→「支払」→「空車」の順に押すと、走行ルートと料金が保存されます。</p>',
    { open(b) { showTrip(all.find(t => t.id === b.dataset.id)); } });
}

// ============ 配車記録と統計オーバーレイ ============
let recOverlays = [], sliderMin = 0, live = true;
const nowMin = () => { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); };
function renderRecords() {
  recOverlays.forEach(o => o.setMap(null)); recOverlays = [];
  const show = PRO && cfg.legend;
  document.body.classList.toggle('nolegend', !show);
  if (!show || !map) return;
  const dow = $('#dowSel').value;
  for (const r of records) {
    if (dow !== '' && r.dow !== +dow) continue;
    const lv = L.diffLevel(L.timeDiffMin(r.time, sliderMin));
    recOverlays.push(new G.Circle({ map, center: r, radius: 30, strokeColor: lv.color, strokeWeight: 1, fillColor: lv.color, fillOpacity: .22, clickable: false }));
    const m = new G.Marker({ map, position: r, zIndex: 10, icon: { path: G.SymbolPath.CIRCLE, scale: 6, fillColor: lv.color, fillOpacity: .9, strokeColor: '#fff', strokeWeight: 1.5 } });
    m.addListener('click', () => showRecord(r)); recOverlays.push(m);
  }
}
function setSlider(min, isLive) {
  sliderMin = min; live = isLive; $('#slider').value = min; $('#clock').textContent = L.minToHhmm(min);
  $('#btnLive').classList.toggle('on', live); renderRecords();
}
function addRecordDialog(pos, address) {
  dialog(`<h2>配車記録を追加</h2><div class="addr">📍 ${esc(address) || `${pos.lat.toFixed(5)}, ${pos.lng.toFixed(5)}`}</div>
    <label>時刻（配車アプリが鳴った時間）</label><input id="rTime" type="time" value="${L.minToHhmm(nowMin())}">
    <label>メモ（任意）</label><input id="rMemo" type="text">
    <div class="actions"><button class="txt" data-a="close">キャンセル</button><button class="btn orange" style="flex:none" data-a="ok">登録</button></div>`, {
    ok() {
      const now = new Date();
      records.push({ id: 'r' + now.getTime(), time: $('#rTime').value || L.minToHhmm(nowMin()), lat: pos.lat, lng: pos.lng, address, memo: $('#rMemo').value, type: 'normal', createdAt: now.toISOString(), dow: now.getDay() });
      saveRecords(); closeDialog(); clearPin(); renderRecords(); toast('配車記録を登録しました');
    },
  });
}
const pickOnMap = () => new Promise(res => pickResolve = res);
function showRecord(r) {
  dialog(`<h2>配車記録</h2><div class="addr">📍 ${esc(r.address)}</div>
    <p><b>${md(r.createdAt)}（${L.DOW[r.dow][0]}） ${r.time}</b></p>${r.memo ? `<p>メモ：${esc(r.memo)}</p>` : ''}
    <div class="actions"><button class="txt" data-a="del" style="color:#c62828">削除</button><button class="txt" data-a="close">閉じる</button><button class="btn blue" style="flex:none" data-a="nav">ここへナビ</button></div>`, {
    del() { records = records.filter(x => x.id !== r.id); saveRecords(); closeDialog(); renderRecords(); },
    nav() { closeDialog(); previewRoute(r, r.address); },
  });
}

// ============ 地図中央の十字：現在地からの距離と、その地点へのルート検索 ============
const crossDist = m => m < 1000 ? `${Math.round(m)}m` : `${(m / 1000).toFixed(m < 100000 ? 1 : 0)}km`;
// 現在地と十字を結ぶ線は、地図の部品ではなく画面に直接描く。地図の線は描き直しが遅れて、指の動きについてこないため。
const merc = p => { const s = Math.sin(p.lat * Math.PI / 180); return { x: (p.lng + 180) / 360 * 256, y: (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * 256 }; };
let crossRaf = 0;
function drawCrossLine() { // 画面の中央（十字）から、現在地が画面上に見えている位置まで
  const svg = $('#crossLine'), ln = svg.firstElementChild;
  if (!me || $('#cross').hidden) { svg.style.display = 'none'; return false; }
  const c = ll(map.getCenter()), a = merc(c), b = merc(me), k = 2 ** (map.getZoom() || 0), h = (map.getHeading?.() || 0) * Math.PI / 180;
  let dx = b.x - a.x; if (dx > 128) dx -= 256; if (dx < -128) dx += 256; dx *= k; const dy = (b.y - a.y) * k;
  let x = dx * Math.cos(h) + dy * Math.sin(h), y = -dx * Math.sin(h) + dy * Math.cos(h); // 地図を回しているときは、その分だけ回す
  const len = Math.hypot(x, y), max = 4000; if (len > max) { x *= max / len; y *= max / len; } // 現在地がずっと遠いときは、方向だけ合わせて画面の外まで引く
  const cx = innerWidth / 2, cy = innerHeight / 2;
  ln.setAttribute('x1', cx); ln.setAttribute('y1', cy); ln.setAttribute('x2', cx + x); ln.setAttribute('y2', cy + y);
  svg.style.display = '';
  $('#crossDist').textContent = crossDist(L.haversine(me, c));
  return true;
}
function crossLoop() { crossRaf = drawCrossLine() ? requestAnimationFrame(crossLoop) : 0; } // 十字が出ている間は、画面の書き換えのたびに引き直す
function updateCross() {
  if (!map) return;
  const on = !follow && !nav && !pin && $('#sheet').hidden; // 地図を自分で動かしているときだけ出す
  $('#cross').hidden = !on; if (!on) $('#crossMenu').hidden = true;
  if ($('#crossMenu').hidden) $('#crossDist').style.visibility = '';
  $('#crossDist').hidden = !(on && me);
  if (drawCrossLine() && !crossRaf) crossRaf = requestAnimationFrame(crossLoop);
}
function crossAction(a) {
  const c = ll(map.getCenter()); $('#crossMenu').hidden = true;
  if (!PRO && a !== 'back') return showUpsell(a === 'route' ? 'route' : 'search');
  if (a === 'route') previewRoute(c, '地図で指定した地点');
  if (a === 'info') setPin(c);
  if (a === 'near') showQuick();
  if (a === 'back') { follow = true; setFollowUi(); if (me) map.panTo(me); }
}

// ============ 検索とピン ============
let pin = null, pinInfo = null;
function clearPin() { pin?.setMap(null); pin = null; $('#pinBar').hidden = true; updateCross(); }
async function setPin(pos, name = '', address = '') {
  clearPin(); closeSheet();
  pin = new G.Marker({ map, position: pos, draggable: true, zIndex: 500 }); // ずれていたらドラッグで直せる
  pin.addListener('dragend', e => setPin(ll(e.latLng))); updateCross();
  pinInfo = { pos, name, address: address || await revGeo(pos) };
  renderPinBar();
}
function renderPinBar() {
  const bar = $('#pinBar'), fav = favIndex(pinInfo.pos) >= 0;
  bar.innerHTML = `<h2><span style="font-size:15px">📍 ${esc(pinInfo.name ? pinInfo.name + '　' : '')}<small style="color:#666;font-weight:400">${esc(pinInfo.address)}</small></span><button data-a="x">✕</button></h2>
    <div class="row"><button class="btn blue" data-a="nav">ここへナビ</button><button class="btn" data-a="fav" style="flex:none;padding:0 14px">${fav ? '★ 登録済み' : '☆ お気に入り'}</button>${PRO ? '<button class="btn orange" data-a="rec">配車記録を追加</button>' : ''}</div>`;
  bar.hidden = false;
  bar.onclick = e => { const a = e.target.closest('[data-a]')?.dataset.a; if (a === 'x') clearPin(); if (a === 'nav') previewRoute(pinInfo.pos, pinInfo.name || pinInfo.address); if (a === 'rec') addRecordDialog(pinInfo.pos, pinInfo.address); if (a === 'fav') toggleFav(); };
}

// ============ お気に入り地点と周辺検索 ============
// 検索欄を空のままタップすると、周辺検索のボタンとお気に入りの一覧が出る
let favs = ls.get('favs', []); // [{ name, address, lat, lng }]
const NEAR = [['parking', '🅿', '駐車場'], ['gas_station', '⛽', 'ガソリン'], ['convenience_store', '🏪', 'コンビニ'], ['public_bathroom', '🚻', 'トイレ'], ['hospital', '🏥', '病院'], ['train_station', '🚉', '駅']];
const favIndex = p => favs.findIndex(f => L.haversine(f, p) < 15);
function toggleFav() {
  const i = favIndex(pinInfo.pos);
  if (i >= 0) { favs.splice(i, 1); toast('お気に入りから外しました'); }
  else {
    if (favs.length >= 50) return toast('お気に入りは 50 件までです。使わないものを外してください', 4500);
    const name = prompt('お気に入りの名前', pinInfo.name || pinInfo.address); if (name === null) return;
    favs.unshift({ name: name.trim() || pinInfo.name || pinInfo.address, address: pinInfo.address, lat: pinInfo.pos.lat, lng: pinInfo.pos.lng }); toast('お気に入りに登録しました');
  }
  ls.set('favs', favs); kvMark('favs'); renderPinBar();
}
const goPlace = r => { follow = false; setFollowUi(); map.setCenter(r.pos); map.setZoom(17); setPin(r.pos, r.name, r.address); };
function showQuick() {
  if (!PRO) return;
  const box = $('#results'); box.hidden = false;
  box.innerHTML = `<div class="near"><small>周辺を探す</small>${NEAR.map(([t, ic, name]) => `<button data-n="${t}">${ic} ${name}</button>`).join('')}</div>`
    + (favs.length ? favs.map((f, i) => `<div class="favrow"><button data-f="${i}"><b>★ ${esc(f.name)}</b><small>${esc(f.address)}${me ? '　' + crossDist(L.haversine(me, f)) : ''}</small></button><button data-fx="${i}" aria-label="お気に入りから外す">✕</button></div>`).join('')
      : '<p class="hint">お気に入りはまだありません。地図で地点を選んで「☆ お気に入り」を押すと、ここからすぐに行き先にできます。</p>');
  box.onclick = e => {
    const n = e.target.closest('[data-n]'), f = e.target.closest('[data-f]'), x = e.target.closest('[data-fx]');
    if (n) return searchNearby(n.dataset.n);
    if (x) { favs.splice(+x.dataset.fx, 1); ls.set('favs', favs); kvMark('favs'); return showQuick(); }
    if (f) { box.hidden = true; const v = favs[+f.dataset.f], pos = { lat: v.lat, lng: v.lng }; clearPin(); previewRoute(pos, v.name); } // お気に入りは、選んだらすぐルートを出す
  };
}
// 周辺検索：地図を動かしているときは画面の中央、そうでなければ現在地のまわりを探し、近い順に並べる
async function searchNearby(type) {
  const label = NEAR.find(n => n[0] === type)[2], c = (!follow && map ? ll(map.getCenter()) : null) || (me ? { lat: me.lat, lng: me.lng } : ll(map.getCenter()));
  const box = $('#results'); box.hidden = false; box.innerHTML = '<button>検索中…</button>';
  let list = [];
  try {
    const { Place, SearchNearbyRankPreference } = await G.importLibrary('places'), fields = ['displayName', 'formattedAddress', 'location'];
    let places;
    try { ({ places } = await Place.searchNearby({ fields, locationRestriction: { center: c, radius: 2000 }, includedPrimaryTypes: [type], maxResultCount: 10, rankPreference: SearchNearbyRankPreference?.DISTANCE, language: 'ja', region: 'jp' })); }
    catch (e) { console.warn('周辺検索', e); ({ places } = await Place.searchByText({ textQuery: label, fields, language: 'ja', region: 'jp', maxResultCount: 10, locationBias: c })); } // 使えないときは、言葉での検索に切り替える
    list = (places || []).map(p => ({ name: p.displayName, address: cleanAddr(p.formattedAddress), pos: ll(p.location) })).map(r => ({ ...r, d: L.haversine(c, r.pos) })).sort((a, b) => a.d - b.d);
  } catch (e) { console.warn('周辺検索', e); }
  box.innerHTML = list.length ? list.map((r, i) => `<button data-i="${i}"><b>${esc(r.name)}</b><small>${crossDist(r.d)}　${esc(r.address)}</small></button>`).join('') : `<button>近くに${label}が見つかりませんでした</button>`;
  box.onclick = e => { const b = e.target.closest('[data-i]'); box.hidden = true; if (b) goPlace(list[+b.dataset.i]); };
}
async function searchPlaces(q) {
  const geo = async () => { try { const { results } = await new G.Geocoder().geocode({ address: q, region: 'jp', language: 'ja' }); return results.slice(0, 4).map(r => ({ name: cleanAddr(r.formatted_address), address: '', pos: ll(r.geometry.location) })); } catch { return []; } };
  const txt = async () => {
    try {
      const { Place } = await G.importLibrary('places');
      const { places } = await Place.searchByText({ textQuery: q, fields: ['displayName', 'formattedAddress', 'location'], language: 'ja', region: 'jp', maxResultCount: 6, locationBias: map.getCenter() });
      return (places || []).map(p => ({ name: p.displayName, address: cleanAddr(p.formattedAddress), pos: ll(p.location) }));
    } catch (e) { console.warn('場所検索', e); return []; }
  };
  // 番地まで入った住所は、住所専用の検索（ジオコーダー）のほうがピンが正確なので先に出す
  const isAddr = /[0-9０-９]|丁目|番地/.test(q) && /[都道府県市区町村]/.test(q);
  const [a, b] = await Promise.all([geo(), txt()]);
  return isAddr ? [...a, ...b] : [...b, ...a];
}
async function doSearch() {
  if (!PRO) return showUpsell('search');
  const q = $('#q').value.trim(); if (!q) return; $('#q').blur();
  const box = $('#results'); box.hidden = false; box.innerHTML = '<button>検索中…</button>';
  const list = await searchPlaces(q);
  box.innerHTML = list.length ? list.map((r, i) => `<button data-i="${i}"><b>${esc(r.name)}</b><small>${esc(r.address)}</small></button>`).join('') : '<button>見つかりませんでした</button>';
  box.onclick = e => { const b = e.target.closest('[data-i]'); box.hidden = true; if (b) goPlace(list[+b.dataset.i]); };
}
function twoPointDialog() {
  if (!PRO) return showUpsell('route');
  dialog(`<h2>2点間のルート</h2><label>出発地（空欄なら現在地）</label><input id="tA" type="text" placeholder="現在地">
    <label>目的地</label><input id="tB" type="text" value="${esc($('#q').value)}">
    <div class="actions"><button class="txt" data-a="close">キャンセル</button><button class="btn blue" style="flex:none" data-a="ok">ルートを表示</button></div>`, {
    async ok() {
      const a = $('#tA').value.trim(), b = $('#tB').value.trim(); if (!b) return toast('目的地を入力してください');
      const [ra, rb] = await Promise.all([a ? searchPlaces(a) : [], searchPlaces(b)]);
      if (!rb.length || (a && !ra.length)) return toast('場所が見つかりませんでした');
      closeDialog(); previewRoute(rb[0].pos, rb[0].name, a ? ra[0].pos : null);
    },
  });
}

// ============ ルート検索とナビ ============
function mkRoute(path, duration, desc, steps) {
  const cum = L.cumulative(path), total = cum[cum.length - 1] || 0, sum = steps.reduce((s, x) => s + x.dist, 0) || total || 1;
  let acc = 0; steps.forEach(s => { acc += s.dist * total / sum; s.end = acc; });
  return { path, cum, total, duration, desc, steps, turns: steps.filter(s => L.isTurn(s.man)).length };
}
async function routesApi(o, d, via, alt, mod, traffic) { // Routes API。traffic が true のときだけ渋滞を考慮する（料金が高い検索）
  const wp = p => ({ location: { latLng: { latitude: p.lat, longitude: p.lng } } });
  const r = await fetch('https://routes.googleapis.com/directions/v2:computeRoutes', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': mapsKey(), 'X-Goog-FieldMask': 'routes.duration,routes.distanceMeters,routes.description,routes.polyline.encodedPolyline,routes.legs.steps.distanceMeters,routes.legs.steps.navigationInstruction' },
    body: JSON.stringify({ origin: wp(o), destination: wp(d), intermediates: via.map(wp), travelMode: 'DRIVE', routingPreference: traffic ? 'TRAFFIC_AWARE' : 'TRAFFIC_UNAWARE', computeAlternativeRoutes: alt && !via.length, routeModifiers: { avoidTolls: !!mod.avoidTolls, avoidHighways: !!mod.avoidHighways }, languageCode: 'ja', units: 'METRIC' }),
  });
  if (!r.ok) throw new Error('Routes API ' + r.status);
  const j = await r.json(); if (!j.routes?.length) throw new Error('経路なし');
  return j.routes.map(rt => mkRoute(L.decodePolyline(rt.polyline.encodedPolyline), parseInt(rt.duration) || 0, rt.description || '',
    (rt.legs || []).flatMap(l => (l.steps || []).map(s => ({ text: s.navigationInstruction?.instructions || '', man: s.navigationInstruction?.maneuver || '', dist: s.distanceMeters || 0 })))));
}
async function directionsSvc(o, d, via, alt, mod) { // 予備：従来の Directions サービス
  const res = await new G.DirectionsService().route({ origin: o, destination: d, waypoints: via.map(p => ({ location: p, stopover: true })), travelMode: 'DRIVING', provideRouteAlternatives: alt && !via.length, avoidTolls: !!mod.avoidTolls, avoidHighways: !!mod.avoidHighways, drivingOptions: { departureTime: new Date() }, region: 'JP' });
  return res.routes.map(rt => mkRoute(rt.legs.flatMap(l => l.steps.flatMap(s => s.path.map(ll))), rt.legs.reduce((s, l) => s + (l.duration_in_traffic || l.duration).value, 0), rt.summary || '',
    rt.legs.flatMap(l => l.steps.map(s => ({ text: s.instructions.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(), man: s.maneuver || '', dist: s.distance.value })))));
}
// 渋滞を考慮するのは、行き先を決めるときの最初の検索だけ。道を外れたときの引き直し・探索ナビ・IC の形の取得は、安い検索（渋滞を考慮しない）を使う
async function computeRoutes(o, d, via = [], alt = true, mod = cfg, traffic = false) {
  const P = p => ({ lat: p.lat, lng: p.lng });
  try { return await routesApi(P(o), P(d), via.map(P), alt, mod, traffic); }
  catch (e) { console.warn('Routes API が使えないため Directions に切り替え', e); return await directionsSvc(P(o), P(d), via.map(P), alt, mod); }
}
let routeLines = [], destMarker = null;
function clearRoute() { routeLines.forEach(l => l.setMap(null)); routeLines = []; destMarker?.setMap(null); destMarker = null; }
function drawRoutes(routes, sel) {
  routeLines.forEach(l => l.setMap(null));
  routeLines = routes.map((r, i) => new G.Polyline({ map, path: r.path, strokeColor: i === sel ? '#1565c0' : '#9e9e9e', strokeWeight: i === sel ? 7 : 5, strokeOpacity: i === sel ? .9 : .6, zIndex: i === sel ? 5 : 1 }));
}
async function previewRoute(dest, name = '', origin = null, via = []) {
  if (!PRO) return showUpsell('route');
  const from = origin || me; if (!from) return toast('現在地を取得してからもう一度お試しください');
  clearPin(); closeSheet(); clearRoute(); toast('ルートを検索中…');
  let routes; try { routes = await computeRoutes(from, dest, via, true, cfg, true); } catch (e) { console.error(e); return toast('ルートを取得できませんでした（API の設定を確認）', 5000); }
  let sel = 0; follow = false; setFollowUi();
  destMarker = new G.Marker({ map, position: dest, zIndex: 400 });
  const bd = new G.LatLngBounds(); routes[0].path.forEach(p => bd.extend(p)); map.fitBounds(bd, viewPad(320));
  const draw = () => {
    drawRoutes(routes, sel);
    sheet(esc(name || '目的地'), `<div class="alts">${routes.map((r, i) => `<button class="alt ${i === sel ? 'on' : ''}" data-a="sel" data-i="${i}"><small>${i === 0 ? '推奨' : '別ルート' + i}</small><b>${L.fmtDur(r.duration)}</b><small>${L.fmtDist(r.total)}・${hm(Date.now() + r.duration * 1000)}着</small></button>`).join('')}</div>
      <div class="altnote">右左折 ${routes[sel].turns}回${routes[sel].desc ? '　' + esc(routes[sel].desc) + ' 経由' : ''}</div>
      <div class="tags"><button data-a="toll" class="${cfg.avoidTolls ? 'on' : ''}">有料道路を使わない</button><button data-a="hw" class="${cfg.avoidHighways ? 'on' : ''}">高速を使わない</button></div>
      <div class="row"><button class="btn blue" data-a="go">➤ ナビ開始</button></div>`, {
      sel(b) { sel = +b.dataset.i; keepRoute = true; draw(); },
      toll() { cfg.avoidTolls = !cfg.avoidTolls; saveCfg(); keepRoute = true; previewRoute(dest, name, origin, via); },
      hw() { cfg.avoidHighways = !cfg.avoidHighways; saveCfg(); keepRoute = true; previewRoute(dest, name, origin, via); },
      go() { keepRoute = true; closeSheet(); startNav(routes[sel], dest, via); },
    }, () => { if (!keepRoute) clearRoute(); keepRoute = false; }, true);
  };
  draw();
}
let keepRoute = false, nav = null, trafficLayer = null;
function setTraffic(on) { cfg.traffic = on; saveCfg(); trafficLayer ||= new G.TrafficLayer(); trafficLayer.setMap(on ? map : null); $('#navTraffic').classList.toggle('off', !on); }
function startNav(route, dest, via = []) {
  drawRoutes([route], 0);
  nav = { route, dest, via: [...via], idx: 0, off: 0, spoken: new Set(), follow: true, busy: false }; updateCross();
  document.body.classList.add('navi'); $('#nav').hidden = false; $('#navMute').textContent = cfg.voice ? '🔊' : '🔇';
  speak(`ナビを開始します。目的地まで、およそ${L.fmtDur(route.duration)}です。`); wake();
  if (me) navUpdate(me);
}
function endNav(msg) {
  nav = null; document.body.classList.remove('navi'); $('#nav').hidden = true; clearRoute(); destLine();
  map.moveCamera?.({ tilt: 0, heading: 0, zoom: 16 }); follow = true; setFollowUi(); if (msg) { toast(msg); speak(msg); }
}
async function reroute() {
  if (nav.busy) return; nav.busy = true; toast('ルートから外れました。再検索します'); speak('ルートを再検索します');
  try { const [r] = await computeRoutes(me, nav.dest, nav.via, false); if (nav) { nav.route = r; nav.idx = 0; nav.off = 0; nav.spoken.clear(); drawRoutes([r], 0); } }
  catch (e) { console.warn(e); } finally { if (nav) nav.busy = false; }
}
function drawSketch(rt, at) {
  const pts = L.turnSketch(rt.path, rt.cum, at), d = pts.map((q, k) => `${k ? 'L' : 'M'}${q[0].toFixed(1)} ${q[1].toFixed(1)}`).join(''), [a, b] = pts.slice(-2), ang = Math.atan2(b[1] - a[1], b[0] - a[0]) * 180 / Math.PI;
  $('#navSketch').innerHTML = `<svg viewBox="0 0 220 130" preserveAspectRatio="xMidYMid slice" aria-hidden="true"><path d="M110 78V-30" stroke="#55626d" stroke-width="20" stroke-linecap="round"/>
    <path d="${d}" fill="none" stroke="#6f7d88" stroke-width="20" stroke-linecap="round" stroke-linejoin="round"/><path d="${d}" fill="none" stroke="#ff9800" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"/>
    <polygon points="-2,-10 17,0 -2,10" fill="#ff9800" transform="translate(${b[0].toFixed(1)} ${b[1].toFixed(1)}) rotate(${ang.toFixed(1)})"/><text x="6" y="124" font-size="9" fill="#9fb0bd">概略図</text></svg>`;
}
// 目的地の方向が分かるように、現在地から目的地へ細い直線を引く
let destLineOv = null;
function destLine(p) { if (!nav) { destLineOv?.setMap(null); return; } destLineOv ||= new G.Polyline({ strokeColor: '#1a3fd0', strokeWeight: 2, strokeOpacity: .85, clickable: false, zIndex: 2 }); destLineOv.setPath([{ lat: p.lat, lng: p.lng }, { lat: nav.dest.lat, lng: nav.dest.lng }]); destLineOv.setMap(map); }
function navUpdate(p) {
  const rt = nav.route, n = L.nearestOnPath(rt.path, rt.cum, p, nav.idx);
  if (n.dist > 60 && (p.acc ?? 0) < 40) { if (++nav.off >= 4) reroute(); } else { nav.off = 0; nav.idx = n.index; }
  nav.via = nav.via.filter(v => L.haversine(v, p) > 120); // 通過した経由地は再検索の対象から外す
  const along = n.along, remain = Math.max(0, rt.total - along);
  if (remain < 30 && n.dist < 60) return endNav('目的地に到着しました');
  let i = rt.steps.findIndex(s => s.end > along); if (i < 0) i = rt.steps.length - 1;
  const next = rt.steps[i + 1], after = rt.steps[i + 2], dTo = Math.max(0, (rt.steps[i]?.end ?? rt.total) - along);
  const nm = next ? L.stepName(next.text) : { name: '' }, hw = L.isHighwayStep(next) || L.isHighwayStep(rt.steps[i]);
  $('#navArrow').textContent = next ? L.maneuverArrow(next.man) : '🏁';
  $('#navDist').textContent = L.fmtDist(next ? dTo : remain);
  $('#navText').textContent = next ? (nm.name || next.text || '道なりです') : '目的地';   // 交差点・IC・道路の名前を大きく出し、案内文は小さく添える
  $('#navSub').textContent = next && nm.name ? next.text : '';
  $('#nav').classList.toggle('hw', hw);                                                    // 高速に関わる案内は緑
  $('#navNext').hidden = !after; if (after) $('#navNext').textContent = `その先 ${L.maneuverArrow(after.man)} ${L.fmtDist(next.end - rt.steps[i].end)}${L.stepName(after.text).name ? '　' + L.stepName(after.text).name : ''}`;
  const remSec = rt.duration * (rt.total ? remain / rt.total : 0);
  // 曲がり角の概略図：300m 手前から、経路の形を進む向きを上にして出す
  const sk = !!next && dTo <= 300 && L.maneuverArrow(next.man) !== '↑';
  if (sk && nav.sketch !== i) { nav.sketch = i; drawSketch(rt, rt.steps[i].end); }
  if (!sk) nav.sketch = -1;
  $('#navSketch').hidden = !sk;
  // 高速の案内：この先の IC・JCT・料金所を、近いものを下にして 3 つまで
  const pts = hw ? L.highwayAhead(rt.steps, i, along) : [];
  $('#navHw').hidden = !pts.length;
  if (pts.length) $('#navHw').innerHTML = [...pts].reverse().map(x => `<div><i class="${x.kind === 'jct' ? 'jct' : ''}">${x.kind === 'jct' ? L.maneuverArrow(x.man) : x.kind === 'toll' ? '料金' : x.kind === 'rest' ? 'PA' : 'IC'}</i><b>${esc(x.name)}</b><span>${L.fmtDur(remSec * (remain ? x.dist / remain : 0))}<small>${L.fmtDist(x.dist)}</small></span></div>`).join('');
  destLine(p);
  $('#navEta').textContent = hm(Date.now() + remSec * 1000); $('#navRemT').textContent = L.fmtDur(remSec); $('#navRemD').textContent = L.fmtDist(remain);
  $('#navSpeed b').textContent = Math.round(Math.max(0, p.spd || 0) * 3.6);
  if (next && next.text) for (const th of [60, 200, 500]) { // 500m・200m・直前の 3 回案内する
    if (dTo > th) continue;
    if (!nav.spoken.has(`${i}:${th}`)) { [60, 200, 500].filter(x => x >= th).forEach(x => nav.spoken.add(`${i}:${x}`)); speak(th === 60 ? next.text : `およそ${th}メートル先、${next.text}`); }
    break;
  }
  if (nav.follow) map.moveCamera?.({ center: n.dist < 40 ? n.point : p, zoom: 17.5, tilt: 50, heading: n.dist < 40 && n.heading != null ? n.heading : heading });
}

// ============ 探索ナビ ============
let exploreOverlays = [], exploreOffset = 0;
function clearExplore() { exploreOverlays.forEach(o => o.setMap(null)); exploreOverlays = []; }
async function openExplore() {
  if (!me) return toast('現在地を取得してからもう一度お試しください');
  const now = new Date(), band = L.timeBand(now);
  const rec = L.clusterDemand(records, { dow: now.getDay(), nowMin: nowMin() });
  const cells = L.mergeDemand(rec, []);
  const stops = L.pickStops(cells, me, { offset: exploreOffset });
  const head = `${L.DOW[now.getDay()]} / ${band.label}（${band.from}〜${band.to}時）`;
  closeSheet(); keepRoute = false; clearExplore(); clearRoute();
  if (!stops.length) return sheet('🧭 探索ナビ', `<p>${head}</p><p>この時間帯（前後3時間）で、現在地から6km以内の配車記録がまだありません。地図をタップして配車記録を登録していくと、需要の高いエリアを回るルートを作れます。</p>`);
  await Promise.all(stops.map(async st => { if (!st.address) st.address = await revGeo(st); }));
  toast('需要予測ルートを作成中…');
  let route; try { [route] = await computeRoutes(me, stops[stops.length - 1], stops.slice(0, -1), false); } catch (e) { console.error(e); return toast('ルートを取得できませんでした', 5000); }
  cells.filter(c => L.haversine(me, c) < 6000).slice(0, 200).forEach(c => exploreOverlays.push(new G.Circle({ map, center: c, radius: 55, strokeWeight: 0, fillColor: '#1e88e5', fillOpacity: .32, clickable: false })));
  stops.forEach((s, i) => exploreOverlays.push(new G.Marker({ map, position: s, label: { text: String(i + 1), color: '#fff', fontWeight: '700' }, zIndex: 300 })));
  drawRoutes([route], 0); follow = false; setFollowUi();
  const bd = new G.LatLngBounds(); route.path.forEach(p => bd.extend(p)); map.fitBounds(bd, viewPad(380));
  sheet('🧭 探索ナビ', `<p style="margin:0 0 6px;color:#555">${head}</p>
    <div class="cards" style="grid-template-columns:1fr"><div class="card c3"><b>${cells.length}箇所</b>需要エリア</div></div>
    <div class="routebox">需要予測ルート（${stops.length}箇所の高需要エリア経由）<div class="big">🕒 約${L.fmtDur(route.duration)}　📏 ${L.fmtDist(route.total)}　↱ 右左折 ${route.turns}回</div>
    ${stops.map(s => `<div class="stop"><span>🚕 ${esc(s.address) || '需要エリア'}</span><span>スコア ${s.pct}%</span></div>`).join('')}</div>
    <div class="row"><button class="btn line" data-a="re">↻ 再生成</button><button class="btn blue" style="flex:2" data-a="go">➤ ナビ開始</button></div>
    <small style="color:#666">🔵 これまでに登録した配車記録から、いまの曜日と時間帯に近いものを点数にしています。</small>`, {
    re() { exploreOffset = (exploreOffset + 3) % Math.max(3, Math.min(cells.length, 15)); openExplore(); },
    go() { keepRoute = true; closeSheet(); clearExplore(); startNav(route, stops[stops.length - 1], stops.slice(0, -1)); },
  }, () => { clearExplore(); if (!keepRoute) clearRoute(); keepRoute = false; }, true);
}

// ============ 高速 IC ハイライト ============
let icOverlays = [];
const icPos = ls.get('icPos', {}), icPaths = ls.get('icPaths', {});
const icAt = ic => icPos[ic.name] || { lat: ic.lat, lng: ic.lng };
const boxIcon = (text, strong) => {
  const w = 16 + text.length * 14, h = 26;
  return { url: 'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect x="1" y="1" width="${w - 2}" height="${h - 2}" fill="${strong ? '#fff' : '#f3f3f3'}" stroke="${strong ? '#111' : '#888'}" stroke-width="${strong ? 2 : 1}"/><text x="${w / 2}" y="18" text-anchor="middle" font-size="13" font-weight="700" fill="${strong ? '#111' : '#666'}" font-family="sans-serif">${text}</text></svg>`), scaledSize: new G.Size(w, h), anchor: new G.Point(w / 2, h / 2) };
};
async function drawIc() {
  icOverlays.forEach(o => o.setMap(null)); icOverlays = [];
  if (!cfg.ic) return;
  for (const s of IC_SECTIONS) {
    const a = icAt(s.outer), b = icAt(s.exit);
    const line = new G.Polyline({ map, path: icPaths[s.road] || [a, b], strokeColor: s.color, strokeWeight: 8, strokeOpacity: .28, clickable: false, zIndex: 0 }); // 指定区間を薄く表示
    icOverlays.push(line);
    for (const [ic, strong] of [[s.exit, true], [s.outer, false]]) {
      const m = new G.Marker({ map, position: icAt(ic), icon: boxIcon(ic.name, strong), draggable: !!cfg.icEdit, zIndex: strong ? 60 : 55, title: `${s.road}　${ic.name}${strong ? '（必ずここで降りる）' : ''}` });
      m.addListener('click', () => toast(`${s.road}：${s.outer.name} → ${s.exit.name}（大阪方面の帰路は ${s.exit.name} で降りる）`, 5000));
      m.addListener('dragend', e => { icPos[ic.name] = ll(e.latLng); ls.set('icPos', icPos); delete icPaths[s.road]; ls.set('icPaths', icPaths); drawIc(); });
      icOverlays.push(m);
    }
    if (!icPaths[s.road]) computeRoutes(a, b, [], false, {}).then(([r]) => { // 実際の道路の形は初回だけ取得して保存
      icPaths[s.road] = r.path.filter((_, i) => i % 3 === 0 || i === r.path.length - 1); ls.set('icPaths', icPaths); line.setPath(icPaths[s.road]);
    }).catch(() => { });
  }
}

// ============ 営業日報と営業分析マップ（有料版） ============
// 乗車記録（走行ルート・運賃・乗車区分）から自動で集計する。入力の手間は増やさない。
const allTrips = async () => (await db.all('trips')).filter(t => t.start && t.end).sort((a, b) => a.start.t - b.start.t);
const catTag = t => { const c = L.CATEGORY[L.rideCategory(t)]; return `<span class="tag" style="background:${c.color}">${c.label}</span>`; };
const catBars = s => ['street', 'app'].map(k => `<div class="catrow"><span>${L.CATEGORY[k].label}（${s[k].count}件）</span><b>${L.yen(s[k].sales)}</b></div><div class="catbar"><i style="width:${s.sales ? s[k].sales / s.sales * 100 : 0}%;background:${L.CATEGORY[k].color}"></i></div>`).join('');
// ============ 営業日報（業務記録）============
// 旅客自動車運送事業運輸規則 第25条がタクシーに記録を求めている項目（運転者、車両、業務の開始・終了の地点と日時、
// 走行距離計、休憩・仮眠、異常、旅客が乗車した区間）をそろえる。書式は法令では決まっていない。
const shifts = ls.get('shifts', {}); // 営業日ごとの業務記録 { start, end, breaks, swap, sleep, incident }
const readShift = day => shifts[day] || { breaks: [] };
function writeShift(day, sh) { kvMark('shift:' + day); shifts[day] = sh; const keys = Object.keys(shifts).sort(); while (keys.length > 400) delete shifts[keys.shift()]; ls.set('shifts', shifts); }
const toLocal = t => t ? new Date(t - new Date(t).getTimezoneOffset() * 60000).toISOString().slice(0, 16) : '';
const fromLocal = v => v ? new Date(v).getTime() : '';
const mdhm = t => t ? `${md(t)} ${hm(t)}` : '';
const odoText = o => o === '' || o == null ? '' : `${(+o).toLocaleString('ja-JP')}km`;
async function stampNow() { const fix = await measure(); if (!fix) return null; return { t: Date.now(), lat: fix.lat, lng: fix.lng, address: await revGeo(fix) }; }
function askOdo(title, done) {
  dialog(`<h2>${title}</h2><p style="font-size:14px;color:#555">車の走行距離計（オドメーター）の数字を入れてください。</p><label>走行距離計（km）</label><input type="number" id="odo" inputmode="decimal">
    <div class="actions"><button class="txt" data-a="later">あとで入れる</button><button class="btn blue" style="flex:none" data-a="ok">保存</button></div>`, {
    ok() { const v = $('#odo').value.trim(); if (v === '' || !(+v >= 0)) return toast('数字で入れてください', 4000); closeDialog(); done(+v); },
    later() { closeDialog(); done(''); },
  });
}
async function showReport(day = L.dayKey(Date.now(), cfg.dayStart)) {
  const list = L.filterTrips(await allTrips(), { from: day, to: day, startHour: cfg.dayStart }), s = L.summarize(list);
  const sh = readShift(day), today = day === L.dayKey(Date.now(), cfg.dayStart), miss = L.reportMissing(cfg.report, sh), od = L.odoDist(sh), th = L.takeHome(list, cfg.pay);
  const open = (sh.breaks || []).find(b => !b.e), at = e => e?.t ? `${mdhm(e.t)}　${esc(e.address || '地点未記入')}${e.odo !== '' && e.odo != null ? `　距離計 ${odoText(e.odo)}` : ''}` : '未記録';
  sheet('営業日報', `<div class="daynav"><button data-a="prev">◀</button><b>${L.dayLabel(day)}</b><button data-a="next">▶</button></div>
    <div class="kpi"><div><small>売上</small><b>${L.yen(s.sales)}</b></div><div><small>乗車件数</small><b>${s.count} 件</b></div></div>
    <div class="kpi sub"><div><small>実車距離</small><b>${(s.dist / 1000).toFixed(1)}km</b></div><div><small>実車時間</small><b>${s.runSec ? L.fmtDur(s.runSec) : '0分'}</b></div><div><small>1件あたり</small><b>${L.yen(s.count ? s.sales / s.count : 0)}</b></div></div>
    ${th ? `<div class="kpi sub take"><div><small>手取りの見込み</small><b>${L.yen(th.pay)}</b></div><div><small>${cfg.pay.taxEx === false ? '売上' : '税抜売上'}${th.fee ? '−手数料' : ''}</small><b>${L.yen(th.base)}</b></div><div><small>歩合率</small><b>${th.rate}%</b></div></div><p class="note">手取りの見込みは目安です（${cfg.pay.taxEx === false ? '売上' : '売上 ÷ 1.1'}${th.fee ? ` − アプリ配車の手数料 ${L.yen(th.fee)}` : ''}）× ${th.rate}%。</p>`
      : '<p class="note">手取りの見込みを出すには、設定で歩合率を入れてください。</p>'}
    <h3>乗車区分別売上</h3>${catBars(s)}
    <h3>業務記録（法令の記載事項）</h3>
    <div class="list shift"><div><b>運転者・車両</b><small>${esc(cfg.report.driver || '運転者 未記入')}　${esc(cfg.report.car || '車両の登録番号 未記入')}${cfg.report.company ? '　' + esc(cfg.report.company) : ''}</small></div>
      <div><b>業務開始</b><small>${at(sh.start)}</small></div><div><b>業務終了</b><small>${at(sh.end)}</small></div>
      <div><b>業務に従事した距離</b><small>${od != null ? odoText(od) : '走行距離計の開始・終了を入れると出ます'}</small></div>
      <div><b>休憩・仮眠</b><small>${(sh.breaks || []).length ? sh.breaks.map(b => `${hm(b.s)}〜${b.e ? hm(b.e) : '（休憩中）'}　${esc(b.address || '')}`).join('<br>') : 'なし'}</small></div>
      <div><b>事故・著しい遅延などの異常</b><small>${esc(sh.incident || 'なし')}</small></div></div>
    <p class="note ${miss.length ? 'warn' : 'ok'}">${miss.length ? '未記入：' + miss.join('、') : '記載事項はそろっています。'}</p>
    ${today ? `<div class="row">${!sh.start?.t ? '<button class="btn blue" data-a="sStart">業務開始を記録</button>' : !sh.end?.t ? `<button class="btn" data-a="sBreak">${open ? '休憩を終了' : '休憩を開始'}</button><button class="btn blue" data-a="sEnd">業務終了を記録</button>` : ''}</div>` : ''}
    <div class="row"><button class="btn" data-a="sEdit">記載事項を編集</button><button class="btn" data-a="print">印刷・PDF</button></div>
    <h3>旅客が乗車した区間</h3>${list.length ? `<div class="list">${list.map(t => `<button data-a="open" data-id="${t.id}"><b>${hm(t.start.t)} → ${hm(t.end.t)}　${L.yen(t.fare || 0)}　${catTag(t)}</b><small>${t.start.address && t.end.address ? `${esc(t.start.address)} → ${esc(t.end.address)}　` : ''}${L.fmtDist(t.meterDist ?? t.dist ?? 0)}${t.payMethod ? '　' + esc(t.payMethod) : ''}</small></button>`).join('')}</div>` : '<p>この日の乗車記録はありません。</p>'}
    ${needAddr(list) ? '<div class="row"><button class="btn" data-a="addr">📍 乗車地・降車地の住所を表示</button></div>' : ''}
    <div class="row"><button class="btn blue" data-a="map">🗺 地図で見る</button><button class="btn" data-a="csv">CSV で保存</button></div>`, {
    async addr() { toast('住所を取得中…'); await fillAddr(list); showReport(day); },
    prev() { showReport(L.shiftDay(day, -1)); }, next() { showReport(L.shiftDay(day, 1)); },
    open(b) { showTrip(list.find(t => t.id === b.dataset.id)); },
    map() { showAnalysis({ range: 'day', from: day, to: day }); },
    async csv() { if (needAddr(list)) { toast('住所を取得中…'); await fillAddr(list); } download(`eigyo_nippo_${day}.csv`, '\ufeff' + L.reportCsv(list, cfg.dayStart, cfg.report, readShift(day), day), 'text/csv'); },
    async sStart() { const st = await stampNow(); if (!st) return; askOdo('業務開始', odo => { writeShift(day, { ...readShift(day), start: { ...st, odo } }); showReport(day); toast('業務開始を記録しました'); }); },
    async sEnd() {
      const st = await stampNow(); if (!st) return;
      askOdo('業務終了', odo => { const cur = readShift(day); (cur.breaks || []).forEach(b => { if (!b.e) b.e = st.t; }); writeShift(day, { ...cur, end: { ...st, odo } }); showReport(day); toast('業務終了を記録しました'); });
    },
    async sBreak() {
      const cur = readShift(day), b = (cur.breaks || []).find(x => !x.e);
      if (b) { b.e = Date.now(); writeShift(day, cur); showReport(day); return toast('休憩の終了を記録しました'); }
      const st = await stampNow(); if (!st) return;
      writeShift(day, { ...cur, breaks: [...(cur.breaks || []), { s: st.t, e: '', address: st.address, lat: st.lat, lng: st.lng }] }); showReport(day); toast('休憩の開始を記録しました');
    },
    sEdit() { editShift(day); },
    async print() { if (needAddr(list)) { toast('住所を取得中…'); await fillAddr(list); } printReport(day, list); },
  });
}
// 記載事項をまとめて直す（押し忘れたときや、あとから書き足すとき）
function editShift(day) {
  const sh = JSON.parse(JSON.stringify(readShift(day))), m = cfg.report; sh.breaks ||= [];
  const point = (k, name) => `<h3>${name}</h3><label>日時</label><input type="datetime-local" id="e_${k}_t" value="${toLocal(sh[k]?.t)}"><label>地点</label><input type="text" id="e_${k}_a" value="${esc(sh[k]?.address || '')}"><label>走行距離計（km）</label><input type="number" inputmode="decimal" id="e_${k}_o" value="${sh[k]?.odo ?? ''}">`;
  const draw = () => {
    dialog(`<h2>記載事項を編集</h2><p style="font-size:13px;color:#666">${L.dayLabel(day)} の業務記録</p>
      <label>運転者の氏名</label><input type="text" id="e_dr" value="${esc(m.driver)}"><label>車両の登録番号（ナンバー）</label><input type="text" id="e_car" value="${esc(m.car)}" placeholder="例：なにわ 500 あ 12-34"><label>事業者名</label><input type="text" id="e_co" value="${esc(m.company)}">
      ${point('start', '業務開始')}${point('end', '業務終了')}
      <h3>休憩・仮眠</h3>${sh.breaks.map((b, i) => `<div class="brk"><span>${mdhm(b.s)}〜${b.e ? hm(b.e) : ''}　${esc(b.address || '')}</span><button data-a="bdel" data-i="${i}">✕</button></div>`).join('') || '<p style="font-size:13px;color:#666;margin:4px 0">記録なし</p>'}
      <label>休憩を追加：開始</label><input type="datetime-local" id="e_bs"><label>終了</label><input type="datetime-local" id="e_be"><label>地点</label><input type="text" id="e_ba"><div class="row" style="margin-top:8px"><button class="btn" data-a="badd">この休憩を追加</button></div>
      <h3>そのほか（あった場合だけ）</h3><label>業務の交替（地点と日時）</label><input type="text" id="e_sw" value="${esc(sh.swap || '')}"><label>睡眠施設の利用（施設の名称と位置）</label><input type="text" id="e_sl" value="${esc(sh.sleep || '')}">
      <label>事故・著しい遅延などの異常（概要と原因）</label><input type="text" id="e_in" value="${esc(sh.incident || '')}">
      <div class="actions"><button class="txt" data-a="close">キャンセル</button><button class="btn blue" style="flex:none" data-a="ok">保存</button></div>`, {
      bdel(b) { keep(); sh.breaks.splice(+b.dataset.i, 1); draw(); },
      badd() { const s0 = fromLocal($('#e_bs').value), e0 = fromLocal($('#e_be').value); if (!s0 || !e0 || e0 < s0) return toast('休憩の開始と終了を入れてください', 4000); const a = $('#e_ba').value.trim(); keep(); sh.breaks.push({ s: s0, e: e0, address: a }); sh.breaks.sort((x, y) => x.s - y.s); draw(); },
      ok() { keep(); cfg.report = { ...m }; saveCfg(); kvMark('report'); writeShift(day, sh); closeDialog(); showReport(day); toast('保存しました'); },
    });
  };
  const keep = () => { // 画面を書き直す前に、入力中の値を控える
    m.driver = $('#e_dr').value.trim(); m.car = $('#e_car').value.trim(); m.company = $('#e_co').value.trim();
    for (const k of ['start', 'end']) { const t = fromLocal($(`#e_${k}_t`).value), a = $(`#e_${k}_a`).value.trim(), o = $(`#e_${k}_o`).value.trim(); sh[k] = t || a || o !== '' ? { ...(sh[k] || {}), t, address: a, odo: o === '' || !(+o >= 0) ? '' : +o } : undefined; }
    sh.swap = $('#e_sw').value.trim(); sh.sleep = $('#e_sl').value.trim(); sh.incident = $('#e_in').value.trim();
  };
  draw();
}
// 印刷用の業務記録（紙に出す、または PDF として保存する）
function printReport(day, list) {
  const sh = readShift(day), m = cfg.report, s = L.summarize(list), od = L.odoDist(sh), row = (a, b) => `<tr><th>${a}</th><td>${b}</td></tr>`;
  const pt = e => e?.t ? `${mdhm(e.t)}　${esc(e.address || '')}${e.odo !== '' && e.odo != null ? `　走行距離計 ${odoText(e.odo)}` : ''}` : '';
  $('#print').innerHTML = `<h1>業務記録（乗務日報）</h1><p class="pd">${L.dayLabel(day)}</p>
    <table class="ph">${row('事業者名', esc(m.company))}${row('運転者の氏名', esc(m.driver))}${row('車両の登録番号', esc(m.car))}${row('業務開始（日時・地点）', pt(sh.start))}${row('業務終了（日時・地点）', pt(sh.end))}
      ${row('業務に従事した距離', od != null ? odoText(od) : '')}${row('主な経過地点', '下の「旅客が乗車した区間」のとおり')}${row('休憩・仮眠（日時・地点）', (sh.breaks || []).map(b => `${mdhm(b.s)}〜${b.e ? hm(b.e) : ''}　${esc(b.address || '')}`).join('<br>') || 'なし')}
      ${row('業務の交替（地点・日時）', esc(sh.swap || 'なし'))}${row('睡眠施設の利用', esc(sh.sleep || 'なし'))}${row('事故・著しい遅延などの異常（概要と原因）', esc(sh.incident || 'なし'))}</table>
    <h2>旅客が乗車した区間</h2>
    <table class="pr"><thead><tr><th>回</th><th>乗車</th><th>降車</th><th>乗車地</th><th>降車地</th><th>実車km</th><th>運賃</th><th>迎車</th><th>合計</th><th>区分</th><th>決済</th></tr></thead>
      <tbody>${list.map((t, i) => { const f = L.fareParts(t); return `<tr><td>${i + 1}</td><td>${hm(t.start.t)}</td><td>${hm(t.end.t)}</td><td>${esc(t.start.address)}</td><td>${esc(t.end.address)}</td><td>${((t.meterDist ?? t.dist ?? 0) / 1000).toFixed(1)}</td><td>${f.meter.toLocaleString()}</td><td>${f.pickup ? f.pickup.toLocaleString() : ''}</td><td>${f.total.toLocaleString()}</td><td>${L.CATEGORY[L.rideCategory(t)].label}</td><td>${esc(t.payMethod || '')}</td></tr>`; }).join('')}</tbody>
      <tfoot><tr><td colspan="5">合計　${s.count} 回</td><td>${(s.dist / 1000).toFixed(1)}</td><td></td><td></td><td>${s.sales.toLocaleString()}</td><td colspan="2"></td></tr></tfoot></table>
    <p class="pn">この記録は 1 年間保存してください（旅客自動車運送事業運輸規則 第25条）。金額と区間はアプリの記録によるもので、金額を修正した乗車は修正後の金額です。</p>`;
  window.print();
}
let anaOverlays = [];
const ana = { range: 'today', from: null, to: null, dow: '', band: '', routes: true, heat: false };
function clearAnalysis() { anaOverlays.forEach(o => o.setMap(null)); anaOverlays = []; }
const priceIcon = text => {
  const w = 16 + text.length * 9, h = 24;
  return { url: 'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect x="1" y="1" width="${w - 2}" height="${h - 2}" rx="7" fill="#fff" stroke="#c9ccd3"/><text x="${w / 2}" y="17" text-anchor="middle" font-size="13" font-weight="700" fill="#222" font-family="sans-serif">${text}</text></svg>`), scaledSize: new G.Size(w, h), anchor: new G.Point(w / 2, h / 2) };
};
async function showAnalysis(preset) {
  if (preset) Object.assign(ana, preset);
  const today = L.dayKey(Date.now(), cfg.dayStart);
  const [from, to] = { today: [today, today], d7: [L.shiftDay(today, -6), today], d30: [L.shiftDay(today, -29), today], all: [null, null], day: [ana.from, ana.to] }[ana.range];
  const list = L.filterTrips(await allTrips(), { from, to, dow: ana.dow, band: ana.band, startHour: cfg.dayStart }), s = L.summarize(list), by = L.salesBy(list);
  closeSheet(); clearAnalysis(); clearPin();
  // 地図：乗車地点（緑）・降車地点（赤）・実車時のルート（手上げ＝青、アプリ＝オレンジ）・各乗車の売上・乗車地点のヒートマップ
  const bd = new G.LatLngBounds(), add = o => (anaOverlays.push(o), o);
  if (ana.heat) for (const c of L.heatCells(list)) add(new G.Circle({ map, center: c, radius: 130, strokeWeight: 0, fillColor: '#e53935', fillOpacity: .16 + .5 * c.pct / 100, clickable: false, zIndex: 1 }));
  const dot = (pos, color) => add(new G.Marker({ map, position: pos, zIndex: 30, icon: { path: G.SymbolPath.CIRCLE, scale: 7, fillColor: color, fillOpacity: 1, strokeColor: '#fff', strokeWeight: 2 } }));
  for (const t of list) {
    const c = L.CATEGORY[L.rideCategory(t)], open = () => showRide(t);
    if (ana.routes && t.pts?.length > 1) add(new G.Polyline({ map, path: t.pts, strokeColor: c.color, strokeWeight: 5, strokeOpacity: .85, zIndex: 20 }));
    dot(t.start, '#3d8b4f').addListener('click', open); dot(t.end, '#d9534f').addListener('click', open);
    if (ana.routes && list.length <= 60) add(new G.Marker({ map, position: t.pts?.[Math.floor((t.pts.length || 1) / 2)] || t.start, icon: priceIcon(L.yen(t.fare || 0)), zIndex: 40 })).addListener('click', open);
    bd.extend(t.start); bd.extend(t.end);
  }
  if (list.length) { follow = false; setFollowUi(); map.fitBounds(bd, viewPad(420)); }
  const tag = (a, v, label, on) => `<button data-a="${a}" data-v="${v}" class="${on ? 'on' : ''}">${label}</button>`;
  const maxH = Math.max(1, ...by.hour.map(x => x.sales)), maxD = Math.max(1, ...by.dow.map(x => x.sales));
  const el = sheet('営業分析マップ', `<div class="kpi"><div><small>${ana.range === 'day' ? L.dayLabel(ana.from) : { today: '本日', d7: '直近7日間', d30: '直近30日間', all: '全期間' }[ana.range]}の売上</small><b>${L.yen(s.sales)}</b></div><div><small>乗車件数</small><b>${s.count} 件</b></div></div>
    <div class="tags">${tag('range', 'today', '今日', ana.range === 'today')}${tag('range', 'd7', '7日間', ana.range === 'd7')}${tag('range', 'd30', '30日間', ana.range === 'd30')}${tag('range', 'all', 'すべて', ana.range === 'all')}</div>
    <div class="row sel"><select id="anaDow"><option value="">全曜日</option>${L.DOW.map((d, i) => `<option value="${i}" ${String(i) === String(ana.dow) ? 'selected' : ''}>${d}</option>`).join('')}</select>
      <select id="anaBand"><option value="">全時間帯</option>${L.BANDS.map(b => `<option value="${b.key}" ${b.key === ana.band ? 'selected' : ''}>${b.label}（${b.from}〜${b.to}時）</option>`).join('')}</select></div>
    <div class="tags">${tag('toggle', 'routes', 'ルートと売上', ana.routes)}${tag('toggle', 'heat', '乗車地点のヒートマップ', ana.heat)}</div>
    <div class="dots"><span><i style="background:${L.CATEGORY.street.color}"></i>手上げ</span><span><i style="background:${L.CATEGORY.app.color}"></i>アプリ</span><span><i style="background:#3d8b4f"></i>乗車</span><span><i style="background:#d9534f"></i>降車</span></div>
    <h3>乗車区分別売上</h3>${catBars(s)}
    <details><summary>時間帯別・曜日別の売上</summary>
      <div class="bars">${by.hour.map((x, h) => `<div style="height:${x.sales / maxH * 100}%;background:#2f5fe0" title="${h}時 ${L.yen(x.sales)}"><span>${h % 3 === 0 ? h : ''}</span></div>`).join('')}</div><br>
      <div class="bars" style="height:70px">${by.dow.map((x, d) => `<div style="height:${x.sales / maxD * 100}%;background:#f08c2e" title="${L.yen(x.sales)}"><span>${L.DOW[d][0]}</span></div>`).join('')}</div><br></details>
    ${list.length ? '' : '<p style="color:#666">この条件に当てはまる乗車記録はありません。</p>'}`, {
    range(b) { showAnalysis({ range: b.dataset.v }); },
    toggle(b) { showAnalysis({ [b.dataset.v]: !ana[b.dataset.v] }); },
  }, clearAnalysis, true);
  el.querySelector('#anaDow').onchange = e => showAnalysis({ dow: e.target.value });
  el.querySelector('#anaBand').onchange = e => showAnalysis({ band: e.target.value });
}
function showRide(t) { // 分析マップ上の 1 件
  dialog(`<h2>${md(t.start.t)} ${hm(t.start.t)} → ${hm(t.end.t)}</h2><p><b style="font-size:24px">${L.yen(t.fare || 0)}</b>　${catTag(t)}</p>
    <p>乗車：<span id="rdS">${esc(t.start.address)}</span><br>降車：<span id="rdE">${esc(t.end.address)}</span></p><p>${L.fmtDist(t.meterDist ?? t.dist ?? 0)}・${L.fmtDur((t.end.t - t.start.t) / 1000)}</p>
    <div class="actions"><button class="txt" data-a="close">閉じる</button><button class="btn blue" style="flex:none" data-a="open">走行ルートを見る</button></div>`, { open() { closeDialog(); showTrip(t); } });
  showAddr(t, '#rdS', '#rdE');
}

// ============ メニューと各画面 ============
function showStats() {
  const byH = Array(24).fill(0), byD = Array(7).fill(0);
  records.forEach(r => { byH[Math.floor(L.hhmmToMin(r.time) / 60)]++; byD[r.dow]++; });
  const mh = Math.max(1, ...byH), mdw = Math.max(1, ...byD);
  sheet('配車統計', `<p>記録 <b>${records.length}</b> 件</p>
    <b>時間帯別</b><div class="bars">${byH.map((n, h) => `<div style="height:${n / mh * 100}%"><span>${h % 3 === 0 ? h : ''}</span></div>`).join('')}</div><br>
    <b>曜日別</b><div class="bars" style="height:80px">${byD.map((n, d) => `<div style="height:${n / mdw * 100}%;background:#1565c0"><span>${L.DOW[d][0]}</span></div>`).join('')}</div><br>
    <div class="row"><button class="btn" data-a="exp">CSV で書き出し</button><button class="btn" data-a="imp">CSV を取り込み</button></div>
    <small style="color:#666">列の順番は「時刻, 住所, 緯度, 経度, メモ, 登録日時」です（スプレッドシート「taxi乗車記録」と同じ）。</small>`, {
    exp() { download('haisha_records.csv', '﻿' + L.recordsToCsv(records), 'text/csv'); },
    imp() {
      const f = Object.assign(document.createElement('input'), { type: 'file', accept: '.csv,text/csv,text/plain' });
      f.onchange = async () => { const add = L.csvToRecords(await f.files[0].text()); records.push(...add); saveRecords(); renderRecords(); toast(`${add.length} 件を取り込みました`); showStats(); };
      f.click();
    },
  });
}
// 料金の設定：地域を選ぶか、数字を自分で入れる。乗車の途中で料金表が変わらないよう、空車のときだけ変えられる
const FARE_LABEL = { base: '初乗り運賃（円）', baseDist: '初乗り距離（m）', unit: '加算額（円）', unitDist: '加算距離（m）', slowKmh: '時間で加算する速度（km/h 以下）', slowSec: '低速時の加算間隔（秒）', pickup: '迎車料金（円）', nightPct: '深夜早朝の割増（%・0 で無し）', nightFrom: '割増の開始（時）', nightTo: '割増の終了（時）' };
function fareSettingsHtml() {
  const f = cfg.fare, lock = meter !== 'vacant' ? 'disabled' : '', c = FC;
  const opt = (v, t) => `<option value="${v}" ${f.preset === v ? 'selected' : ''}>${t}</option>`;
  const inp = k => `<label style="font-weight:400">${FARE_LABEL[k]}</label><input type="number" inputmode="decimal" data-fk="${k}" value="${c[k]}" ${lock}>`;
  return `<label>料金（地域）</label><select id="sFare" ${lock}>${Object.entries(L.FARE_PRESETS).map(([k, v]) => opt(k, v.name)).join('')}${opt('custom', '自由設定（数字を自分で入れる）')}</select>
    <div id="sFareBox">${f.preset === 'custom' ? L.FARE_FIELDS.map(([k]) => inp(k)).join('') : `<p style="font-size:13px;color:#666;margin:6px 0">初乗り ${c.baseDist / 1000}km まで ${L.yen(c.base)}、以降 ${c.unitDist}m ごとに ${L.yen(c.unit)}、時速 ${c.slowKmh}km 以下は ${c.slowSec}秒ごとに ${L.yen(c.unit)}</p>${inp('pickup')}<label class="chk" style="grid-column:1/-1"><input type="checkbox" id="sNight" ${f.night !== false ? 'checked' : ''} ${lock}> 深夜早朝（${c.nightFrom || 22}時〜${c.nightTo ?? 5}時）は ${FC.nightPct || L.FARE_PRESETS[f.preset]?.nightPct || 20}% 増しにする</label>`}</div>
    ${lock ? '<p style="font-size:13px;color:#c62828">料金の設定は、空車のときに変更できます。</p>' : ''}`;
}
function bindFareSettings() {
  const apply = () => { saveCfg(); FC = L.fareConfig(cfg.fare); updateFare(); };
  if ($('#sNight')) $('#sNight').onchange = e => { cfg.fare.night = e.target.checked; apply(); };
  if ($('#sFare')) $('#sFare').onchange = e => {
    if (e.target.value === 'custom' && cfg.fare.preset !== 'custom') cfg.fare.custom = Object.fromEntries(L.FARE_FIELDS.map(([k]) => [k, FC[k]])); // 今の料金表を出発点にする
    cfg.fare.preset = e.target.value; cfg.fare.pickup = null; apply(); showSettings();
  };
  document.querySelectorAll('#sFareBox [data-fk]').forEach(el => el.onchange = () => {
    if (cfg.fare.preset === 'custom') cfg.fare.custom[el.dataset.fk] = el.value; else cfg.fare.pickup = el.value;
    apply(); el.value = FC[el.dataset.fk]; // 範囲外の値は標準に戻るので、実際に使う値を表示し直す
  });
}
// ============ 有料版：アカウント、記録のサーバー保存、位置情報の共有 ============
let cloud = null, account = null, syncing = false, syncAgain = false, syncErr = '', kvErr = '';
const saveTrip = async t => { t.synced = false; await db.put('trips', t); syncTrips(); }; // 変更した記録は「未送信」にして、あとでサーバーへ送る
async function initCloud() {
  if (!CLOUD) return;
  try {
    cloud = await import('./cloud.js'); await cloud.init(SB.url, SB.key);
    setAccount(await cloud.currentUser());
    const paid = new URLSearchParams(location.search).get('paid'); if (paid != null) history.replaceState(null, '', location.pathname); // 支払い画面から戻ってきた目印を URL から消す
    if (paid === '1' && account) afterCheckout();
    cloud.onAuth((ev, user) => {
      if (ev === 'PASSWORD_RECOVERY') return showNewPassword();
      if (ev === 'TOKEN_REFRESHED') refreshSub();
      if (ev === 'SIGNED_IN' || ev === 'SIGNED_OUT' || ev === 'USER_UPDATED') setAccount(user);
    });
    window.addEventListener('online', syncTrips);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) { syncTrips(); refreshSub(); } });
  } catch (e) { console.warn('サーバー連携を開始できません', e); }
}
function setAccount(user) {
  const was = account?.id; account = user ? { id: user.id, email: user.email } : null;
  if (account && ls.get('owner', null) !== account.id) { ls.set('owner', account.id); ls.set('pulledAt', null); ls.set('kvPulledAt', null); } // 別のアカウントなら、サーバーの記録を最初から取り直す
  if (account && was !== account.id) { syncTrips(); refreshSub(); }
  if (!account && BILLING && ls.get('sub', null)) { ls.set('sub', null); if (PRO) return reloadForPlan('ログアウトしたので、無料版に戻ります'); }
  if (!account && share) { share = null; ls.set('share', null); document.body.classList.remove('sharing'); }
}
// 端末の記録とサーバーの記録を合わせる：未送信のものを送り、ほかの端末で増えた・消えたものを受け取る
async function syncTrips() {
  if (!cloud || !account || !PRO) return; // 記録のサーバー保存は有料版の機能
  if (syncing) { syncAgain = true; return; }
  syncing = true;
  try {
    const dirty = (await db.all('trips')).filter(t => t.start && t.end && !t.synced), tomb = ls.get('tomb', []), sent = new Map(dirty.map(t => [t.id, JSON.stringify(t)]));
    const rows = [...dirty.map(t => { const { synced, ...data } = t; return { id: t.id, started_at: new Date(t.start.t).toISOString(), data, deleted: false }; }),
      ...tomb.map(id => ({ id, started_at: new Date().toISOString(), data: {}, deleted: true }))];
    if (rows.length) await cloud.pushTrips(account.id, rows);
    const now = new Map((await db.all('trips')).map(t => [t.id, t]));
    for (const [id, snap] of sent) { const t = now.get(id); if (t && JSON.stringify(t) === snap) { t.synced = true; await db.put('trips', t); } } // 送っている間に変わった記録は、次の回でもう一度送る
    ls.set('tomb', ls.get('tomb', []).filter(id => !tomb.includes(id)));
    const since = ls.get('pulledAt', null), got = await cloud.pullTrips(since); let last = since;
    for (const r of got) {
      last = r.updated_at; const loc = now.get(r.id);
      if (r.deleted) { if (loc) await db.del('trips', r.id); continue; }
      if (ls.get('tomb', []).includes(r.id)) continue;
      if (!loc || loc.synced) await db.put('trips', { ...r.data, id: r.id, synced: true }); // 端末側に未送信の変更があるときは、端末側を優先する
    }
    if (last) ls.set('pulledAt', last);
    ls.set('lastSync', Date.now()); syncErr = '';
    try { await syncKv(); kvErr = ''; } catch (e) { kvErr = e.message; console.warn('業務記録・お気に入りの同期に失敗', e); } // こちらが失敗しても、乗車記録の同期は成功として扱う
  } catch (e) { syncErr = e.message; console.warn('同期に失敗', e); }
  finally { syncing = false; if (syncAgain) { syncAgain = false; syncTrips(); } }
}
// 乗車記録のほかに、端末をまたいで使いたい小さなデータ：業務記録（営業日ごと）、お気に入り地点、日報の記載事項
const kvDirty = new Set(ls.get('kvDirty', []));
function kvMark(key) { if (!CLOUD) return; kvDirty.add(key); ls.set('kvDirty', [...kvDirty]); syncTrips(); }
const kvRead = key => key === 'favs' ? favs : key === 'report' ? cfg.report : key.startsWith('shift:') ? shifts[key.slice(6)] ?? null : null;
function kvApply(key, v) {
  if (key === 'favs' && Array.isArray(v)) { favs = v; ls.set('favs', favs); }
  else if (key === 'report' && v) { cfg.report = { company: '', driver: '', car: '', ...v }; saveCfg(); }
  else if (key.startsWith('shift:') && v) { shifts[key.slice(6)] = v; ls.set('shifts', shifts); }
}
const kvLocalKeys = () => [...(favs.length ? ['favs'] : []), ...(Object.values(cfg.report).some(Boolean) ? ['report'] : []), ...Object.keys(shifts).map(d => 'shift:' + d)];
async function syncKv() {
  const since = ls.get('kvPulledAt', null), got = await cloud.pullKv(since), seen = new Set(); let last = since;
  for (const r of got) { last = r.updated_at; seen.add(r.key); if (!kvDirty.has(r.key)) kvApply(r.key, r.value); } // 端末側に未送信の変更があるものは、端末側を優先する
  if (since == null) for (const k of kvLocalKeys()) if (!seen.has(k)) kvDirty.add(k);                               // このアカウントで初めての同期：この端末にだけあるものを送る
  ls.set('kvPulledAt', last || '1970-01-01T00:00:00+00:00');
  const snap = [...kvDirty].map(k => [k, JSON.stringify(kvRead(k))]);
  if (snap.length) await cloud.pushKv(account.id, snap.map(([key, j]) => ({ key, value: JSON.parse(j) })));
  for (const [k, j] of snap) if (JSON.stringify(kvRead(k)) === j) kvDirty.delete(k);                                // 送っている間に変わったものは、次の回でもう一度送る
  ls.set('kvDirty', [...kvDirty]);
}
// ---- 有料版の契約 ----
let sub = ls.get('sub', null); // { status, until, cancel }
function reloadForPlan(msg) { saveActive(); toast(msg, 4000); setTimeout(() => location.reload(), 1200); }
async function refreshSub() { // 契約状態をサーバーで確かめる。有料版かどうかが変わったら、画面を開き直して切り替える
  if (!BILLING || !cloud || !account) return sub;
  try {
    const r = await cloud.getSub(); sub = r ? { status: r.status, until: r.current_period_end ? new Date(r.current_period_end).getTime() : null, cancel: !!r.cancel_at_period_end } : { status: 'none', until: null, cancel: false };
    ls.set('sub', sub);
    if (subActive(sub) !== PRO) reloadForPlan(subActive(sub) ? '有料版が使えるようになりました' : '有料版の契約が終了しました。無料版に戻ります');
  } catch (e) { console.warn('契約状態を確認できません', e); }
  return sub;
}
async function afterCheckout() { // 支払い画面から戻ってきたところ。Stripe からの通知が届くまで数秒かかることがある
  for (let i = 0; i < 15 && !subActive(sub); i++) { await refreshSub(); if (!subActive(sub)) await new Promise(r => setTimeout(r, 2000)); }
  if (!subActive(sub)) dialog('<h2>お支払いの確認中です</h2><p>手続きの反映に時間がかかっています。1〜2 分後にアプリを開き直してください。それでも有料版にならない場合は、お問い合わせください。</p><div class="actions"><button class="txt" data-a="close">閉じる</button></div>');
}
function planHtml() {
  if (!BILLING) return '';
  const end = sub?.until ? `${new Date(sub.until).getFullYear()}年${md(sub.until)}` : '';
  if (subActive(sub)) return `<div class="addr">⭐ 有料版（${PRICE_LABEL}）<br><small style="color:#555">${sub.cancel ? `解約の手続き済みです。${end} まで使えます。` : sub.status === 'past_due' ? 'お支払いを確認できていません。支払い方法を確認してください。' : `次回の更新日：${end}`}</small></div><div class="row"><button class="btn" data-a="portal">支払い方法の変更・解約</button></div>`;
  return `<div class="addr">無料版をご利用中です</div><p style="font-size:14px;color:#555">有料版（${PRICE_LABEL}）にすると、営業日報、分析マップ、記録のサーバー保存、位置情報の共有が使えます。いつでも解約できます。</p><div class="row"><button class="btn blue" data-a="buy">有料版に申し込む</button></div>`;
}
const planActions = {
  async buy(b) { busy(b, true); try { const r = await cloud.billing('checkout'); if (r.already) { await refreshSub(); return showAccount('すでに有料版をご契約中です'); } saveActive(); location.href = r.url; } catch (e) { showAccount('', e.message); } },
  async portal(b) { busy(b, true); try { const r = await cloud.billing('portal'); saveActive(); location.href = r.url; } catch (e) { showAccount('', e.message); } },
};
const busy = (b, on) => { if (b) { b.disabled = on; b.style.opacity = on ? .5 : ''; } };
function showAccount(note = '', err = '') {
  if (!cloud) return toast('サーバーに接続できません。通信の状態を確認して、開き直してください', 5000);
  const head = `<h2>アカウント</h2>${note ? `<p style="color:#1b7a3a">${esc(note)}</p>` : ''}${err ? `<p style="color:#c62828">${esc(err)}</p>` : ''}`;
  if (account) {
    const last = ls.get('lastSync', 0);
    return dialog(`${head}<div class="addr">👤 ${esc(account.email)}</div>${planHtml()}
      ${PRO ? '' : '<!--'}<p style="font-size:14px;color:#555">乗車記録・業務記録・お気に入りはサーバーに保存され、同じアカウントでログインした端末で同じものを使えます。<br>${syncErr ? `<span style="color:#c62828">同期できていません：${esc(syncErr)}</span>` : last ? `最後の同期：${md(last)} ${hm(last)}` : 'まだ同期していません'}${kvErr ? `<br><span style="color:#c62828">業務記録とお気に入りは同期できていません：${esc(kvErr)}</span>` : ''}</p>
      ${PRO ? '' : '-->'}<div class="row">${PRO ? '<button class="btn blue" data-a="sync">今すぐ同期</button>' : ''}<button class="btn" data-a="out">ログアウト</button></div>
      <div class="actions"><button class="txt" data-a="close">閉じる</button></div>`, {
      ...planActions,
      async sync(b) { busy(b, true); await syncTrips(); showAccount(syncErr ? '' : '同期しました'); },
      async out(b) {
        if ((await db.all('trips')).some(t => t.start && t.end && !t.synced) && !confirm('まだサーバーに送れていない記録があります。ログアウトしますか？（その記録はこの端末に残ります）')) return;
        busy(b, true);
        try { if (share) await stopShare(); await cloud.signOut(); } catch (e) { return showAccount('', e.message); }
        for (const t of await db.all('trips')) if (t.synced) await db.del('trips', t.id); // サーバーに保存済みの記録は、この端末から消す（サーバーには残る）
        if (!kvDirty.size) { favs = []; ls.set('favs', favs); for (const d of Object.keys(shifts)) delete shifts[d]; ls.set('shifts', shifts); cfg.report = { company: '', driver: '', car: '' }; saveCfg(); } // サーバーに保存済みの業務記録・お気に入りも端末から消す
        ls.set('pulledAt', null); ls.set('kvPulledAt', null); ls.set('owner', null); ls.set('lastSync', 0); setAccount(null); showAccount('ログアウトしました');
      },
    });
  }
  dialog(`${head}<p style="font-size:14px;color:#555">${BILLING && !PRO ? `有料版（${PRICE_LABEL}）の申し込みには、アカウントの登録が必要です。登録・ログインのあとに、申し込みに進めます。` : 'ログインすると、乗車記録がサーバーに保存され、機種変更をしても、複数の端末でも、同じ記録を使えます。'}</p>
    <label>メールアドレス</label><input type="text" id="aMail" inputmode="email" autocomplete="email" autocapitalize="off">
    <label>パスワード（8 文字以上）</label><input type="password" id="aPw" autocomplete="current-password">
    <div class="row" style="margin-top:14px"><button class="btn blue" data-a="in">ログイン</button><button class="btn" data-a="up">新規登録</button></div>
    <div class="actions"><button class="txt" data-a="forgot">パスワードを忘れた</button><button class="txt" data-a="close">閉じる</button></div>`, {
    async in(b) { const v = cred(); if (!v) return; busy(b, true); try { await cloud.signIn(...v); setAccount(await cloud.currentUser()); showAccount('ログインしました'); } catch (e) { showAccount('', e.message); } },
    async up(b) {
      const v = cred(); if (!v) return; busy(b, true);
      try { const r = await cloud.signUp(...v); if (r.needsConfirm) return showAccount('確認のメールを送りました。メールの中のリンクを開いてから、ログインしてください。'); setAccount(await cloud.currentUser()); showAccount('登録しました'); }
      catch (e) { showAccount('', e.message); }
    },
    async forgot(b) {
      const mail = $('#aMail').value.trim(); if (!/^\S+@\S+\.\S+$/.test(mail)) return toast('メールアドレスを入力してから押してください', 4000);
      busy(b, true); try { await cloud.resetPassword(mail); showAccount('パスワードを決め直すためのメールを送りました。'); } catch (e) { showAccount('', e.message); }
    },
  });
}
function cred() {
  const mail = $('#aMail').value.trim(), pw = $('#aPw').value;
  if (!/^\S+@\S+\.\S+$/.test(mail)) { toast('メールアドレスを入力してください', 4000); return null; }
  if (pw.length < 8) { toast('パスワードは 8 文字以上にしてください', 4000); return null; }
  return [mail, pw];
}
function showNewPassword(err = '') { // パスワードを忘れたときのメールから戻ってきたところ
  dialog(`<h2>新しいパスワード</h2>${err ? `<p style="color:#c62828">${esc(err)}</p>` : ''}<label>新しいパスワード（8 文字以上）</label><input type="password" id="aPw" autocomplete="new-password">
    <div class="actions"><button class="txt" data-a="close">やめる</button><button class="btn blue" style="flex:none" data-a="ok">変更する</button></div>`, {
    async ok(b) { const pw = $('#aPw').value; if (pw.length < 8) return toast('パスワードは 8 文字以上にしてください', 4000); busy(b, true); try { await cloud.setPassword(pw); showAccount('パスワードを変更しました'); } catch (e) { showNewPassword(e.message); } },
  });
}

// ---- 位置情報の共有：期限つきのリンクを作り、開いた人に車の現在地を見せる ----
let share = ls.get('share', null), shareSent = 0; // share = { token, exp }
if (share) document.body.classList.add('sharing');
const shareUrl = () => new URL('share.html?t=' + share.token, location.href).href;
const sharePos = () => ({ lat: me.lat, lng: me.lng, heading: Math.round(heading), status: meter });
function shareTick(now = false) { // 位置が変わるたびに呼ばれる。送るのは 10 秒に 1 回まで（メーターを押したときはすぐ送る）
  if (!share) return;
  if (Date.now() > share.exp) { share = null; ls.set('share', null); document.body.classList.remove('sharing'); return toast('位置情報の共有は、期限が来たので終了しました', 5000); }
  if (!cloud || !account || !me) return;
  if (!now && Date.now() - shareSent < 10000) return;
  shareSent = Date.now(); cloud.updateShare(share.token, sharePos()).catch(e => console.warn('位置を送れません', e));
}
async function stopShare() { const t = share.token; share = null; ls.set('share', null); document.body.classList.remove('sharing'); await cloud.stopShare(t); }
function showShare(err = '') {
  if (!account) return dialog(`<h2>位置情報を共有</h2><p>位置情報の共有には、ログインが必要です。</p><div class="actions"><button class="txt" data-a="close">閉じる</button><button class="btn blue" style="flex:none" data-a="go">ログインする</button></div>`, { go() { showAccount(); } });
  const e = err ? `<p style="color:#c62828">${esc(err)}</p>` : '';
  if (share && Date.now() < share.exp) {
    const left = Math.max(1, Math.round((share.exp - Date.now()) / 60000));
    return dialog(`<h2>位置情報を共有中</h2>${e}<p style="font-size:14px;color:#555">このリンクを開いた人は、<b>${hm(share.exp)} まで</b>（あと約 ${left >= 60 ? Math.floor(left / 60) + ' 時間 ' : ''}${left % 60} 分）車の現在地を地図で見られます。</p>
      <input type="text" id="shUrl" readonly value="${esc(shareUrl())}" onclick="this.select()">
      <div class="row" style="margin-top:12px"><button class="btn blue" data-a="copy">リンクをコピー</button>${navigator.share ? '<button class="btn" data-a="send">送る</button>' : ''}</div>
      <div class="actions"><button class="txt" style="color:#c62828" data-a="stop">共有を停止</button><button class="txt" data-a="close">閉じる</button></div>`, {
      async copy() { try { await navigator.clipboard.writeText(shareUrl()); toast('コピーしました'); } catch { $('#shUrl').select(); toast('リンクを長押ししてコピーしてください', 4000); } },
      send() { navigator.share({ title: 'タクシーの現在地', text: 'タクシーの現在地をこちらで確認できます', url: shareUrl() }).catch(() => {}); },
      async stop(b) { busy(b, true); try { await stopShare(); closeDialog(); toast('共有を停止しました。リンクはもう使えません', 4500); } catch (x) { showShare(x.message); } },
    });
  }
  dialog(`<h2>位置情報を共有</h2>${e}<p style="font-size:14px;color:#555">お客様に送るリンクを作ります。リンクを開いた人は、期限まで車の現在地を地図で見られます（アプリを入れてもらう必要はありません）。</p>
    <label>共有する時間</label><div class="tags" id="shHours"><button data-h="1" class="on">1 時間</button><button data-h="3">3 時間</button><button data-h="12">12 時間</button></div>
    <p style="font-size:13px;color:#666">リンクを知っている人は誰でも見られます。期限が来るか「共有を停止」を押すと、見られなくなります。乗車記録や売上は共有されません。</p>
    <div class="actions"><button class="txt" data-a="close">閉じる</button><button class="btn blue" style="flex:none" data-a="start">リンクを作る</button></div>`, {
    async start(b) {
      if (!me) return toast('現在地を取得してから、もう一度押してください', 4000);
      busy(b, true);
      try { share = await cloud.startShare(account.id, +$('#shHours .on').dataset.h, sharePos()); ls.set('share', share); shareSent = Date.now(); document.body.classList.add('sharing'); showShare(); }
      catch (x) { showShare(x.message); }
    },
  });
  $('#shHours').onclick = ev => { const b = ev.target.closest('[data-h]'); if (b) document.querySelectorAll('#shHours [data-h]').forEach(x => x.classList.toggle('on', x === b)); };
}

// ---- 有料版の案内 ----
// 無料版で有料の機能を押したときに出す。どの機能が何回押されたか、月額で使いたいと答えた人が何人いるかを、名前も位置情報も付けずに記録する（売れるかどうかを確かめるため）
let fbSent = 0;
function fb(kind, feature, choice = '') {
  if (!SB.url || !SB.key || fbSent++ >= 30) return; // 1 回の起動で送るのは 30 件まで
  let did = ls.get('did', null); if (!did) { did = [...crypto.getRandomValues(new Uint8Array(8))].map(x => x.toString(16).padStart(2, '0')).join(''); ls.set('did', did); } // 同じ端末を二重に数えないための、でたらめな番号
  fetch(SB.url + '/rest/v1/feedback', { method: 'POST', keepalive: true, headers: { apikey: SB.key, 'Content-Type': 'application/json', Prefer: 'return=minimal' }, body: JSON.stringify({ device: did, kind, feature, choice, edition: PRO ? 'pro' : 'free' }) }).catch(() => {});
}
const UPSELL = [['nav', 'ナビ・検索'], ['report', '営業日報'], ['analysis', '分析マップ'], ['sync', '記録の保存']];
function showUpsell(from) {
  fb('open', from);
  const list = '<ul style="font-size:14px;color:#444;padding-left:20px;line-height:1.7"><li>目的地の検索、ルート、ナビ、お気に入り地点、周辺検索</li><li>営業日報の自動作成（印刷・CSV）、手取りの見込み</li><li>営業分析マップ</li><li>記録のサーバー保存、位置情報の共有リンク</li></ul>';
  if (BILLING) return dialog(`<h2>有料版（${PRICE_LABEL}）</h2><p style="font-size:14px;color:#555">この機能は有料版で使えます。</p>${list}<div class="actions"><button class="txt" data-a="close">閉じる</button><button class="btn blue" style="flex:none" data-a="go">申し込みに進む</button></div>`, { go() { fb('want', from, 'buy'); closeDialog(); showAccount(); } });
  dialog(`<h2>有料版（準備中）</h2><p style="font-size:14px;color:#555">この機能は、乗務員向けの有料版（${PRICE_LABEL}の予定）で使えるようになります。</p>${list}
    <label>いちばん使いたい機能（発売の参考にします）</label><div class="tags" id="upWant">${UPSELL.map(([k, t]) => `<button data-w="${k}">${t}</button>`).join('')}</div>
    <p style="font-size:12px;color:#777">送られるのは、押したボタンと選んだ機能だけです。名前・連絡先・位置情報は送りません。</p>
    <div class="actions"><button class="txt" data-a="no">使わない</button><button class="btn blue" style="flex:none" data-a="want">発売されたら使いたい</button></div>`, {
    want() { fb('want', from, $('#upWant .on')?.dataset.w || ''); closeDialog(); toast('ありがとうございます。発売の参考にします', 4000); },
    no() { fb('no', from, $('#upWant .on')?.dataset.w || ''); closeDialog(); },
  });
  $('#upWant').onclick = e => { const b = e.target.closest('[data-w]'); if (b) document.querySelectorAll('#upWant [data-w]').forEach(x => x.classList.toggle('on', x === b)); };
}

function showSettings() {
  const chk = (k, t) => `<button data-a="t" data-k="${k}" class="${cfg[k] ? 'on' : ''}">${t}</button>`;
  dialog(`<h2>設定</h2>${PRO ? `<div class="tags">${chk('voice', '音声案内')}${chk('avoidTolls', '有料道路を使わない')}${chk('avoidHighways', '高速を使わない')}${chk('icEdit', 'IC の位置を調整する')}</div>` : ''}
    ${PRO ? `<p style="font-size:13px;color:#666">「IC の位置を調整する」をオンにすると、高速 IC のラベルをドラッグして正しい位置に直せます。</p>
    <label>営業日の区切り（この時刻より前の乗車は、前日の営業日報に入れる）</label><select id="sDay">${[0, 1, 2, 3, 4, 5, 6, 7, 8].map(h => `<option value="${h}" ${h === cfg.dayStart ? 'selected' : ''}>${h}時</option>`).join('')}</select>` : ''}
    ${fareSettingsHtml()}
    ${PRO ? `<label>手取りの見込み（営業日報に目安を出す）</label><div id="sPayBox"><label style="font-weight:400">歩合率（%）</label><input type="number" inputmode="decimal" id="sRate" value="${esc(cfg.pay.rate)}" placeholder="例：60"><label style="font-weight:400">アプリ配車の手数料（%）</label><input type="number" inputmode="decimal" id="sFee" value="${esc(cfg.pay.appFee)}" placeholder="0"></div><label class="chk"><input type="checkbox" id="sTax" ${cfg.pay.taxEx !== false ? 'checked' : ''}> 売上から消費税（10%）を除いて計算する</label>` : ''}
    ${BILLING ? '' : `<label>版の切り替え（課金の仕組みができるまでの仮の機能）</label>
    <div class="tags"><button data-a="ed" data-v="free" class="${PRO ? '' : 'on'}">無料版</button><button data-a="ed" data-v="pro" class="${PRO ? 'on' : ''}">有料版</button></div>`}
    <div class="actions">${MAPS_KEY ? '' : '<button class="txt" data-a="key">API キーを変更</button>'}<button class="txt" data-a="close">閉じる</button></div>`, {
    ed(b) { if ((b.dataset.v === 'pro') === PRO) return; saveActive(); ls.set('edition', b.dataset.v); location.reload(); },
    t(b) { cfg[b.dataset.k] = !cfg[b.dataset.k]; saveCfg(); if (b.dataset.k === 'icEdit') drawIc(); showSettings(); },
    key() { showSetup(); },
  });
  if ($('#sDay')) $('#sDay').onchange = e => { cfg.dayStart = +e.target.value; saveCfg(); };
  bindFareSettings();
  if ($('#sRate')) { $('#sRate').onchange = e => { cfg.pay.rate = e.target.value.trim(); saveCfg(); }; $('#sFee').onchange = e => { cfg.pay.appFee = e.target.value.trim(); saveCfg(); }; $('#sTax').onchange = e => { cfg.pay.taxEx = e.target.checked; saveCfg(); }; }
}
function showMenu() {
  const item = (a, ic, t, sub = '') => `<button data-a="${a}"><span>${ic}</span><span>${t}${sub ? `<small>${sub}</small>` : ''}</span></button>`;
  const go = f => () => { closeSheet(); f(); };
  sheet('メニュー', `<div class="menu">${PRO ? item('report', '📒', '営業日報', '売上と乗車件数を自動集計') + item('analysis', '🗺', '営業分析マップ', '売上の出やすい場所・曜日・時間帯') : ''}${item('trips', '🧾', '乗車記録', '走行ルートと料金')}${PRO ? item('explore', '🧭', '探索ナビ', '配車記録から巡回ルートを作成') + item('stats', '📊', '配車統計') : ''}
    ${PRO ? item('legend', '🗂', `統計オーバーレイ ${cfg.legend ? '非表示' : '表示'}`) + item('ic', '🛣', `高速ICハイライト ${cfg.ic ? '非表示' : '表示'}`) : ''}${item('traffic', '🚦', `渋滞情報 ${cfg.traffic ? '非表示' : '表示'}`)}${item('fare', '💴', '料金のしくみ')}${CLOUD && PRO ? item('share', '📡', '位置情報を共有', share ? '共有中（タップで確認・停止）' : 'お客様に現在地のリンクを送る') : ''}${CLOUD ? item('account', PRO ? '👤' : '⭐', PRO ? 'アカウント' : '有料版・アカウント', account ? esc(account.email) : PRO ? 'ログインすると記録がサーバーに保存されます' : `営業日報や分析が使える有料版（${PRICE_LABEL}）`) : ''}${!PRO && !CLOUD ? item('pro', '⭐', '有料版について', `ナビ・営業日報・分析（${PRICE_LABEL}）`) : ''}${item('set', '🔧', '設定')}</div>`, {
    pro: go(() => showUpsell('menu')),
    share: go(showShare), account: go(() => showAccount()),
    report: go(() => showReport()), analysis: go(() => showAnalysis()),
    explore: go(openExplore), trips: go(showTripList), stats: go(showStats), set: go(showSettings),
    fare: go(() => { const c = FC; dialog(`<h2>料金のしくみ</h2><p style="color:#666">${esc(c.name)}の料金（設定で変更できます）</p><p>初乗り <b>${c.baseDist / 1000}km まで ${L.yen(c.base)}</b></p><p>以降 <b>${c.unitDist}m ごとに ${L.yen(c.unit)}</b></p><p>時速 ${c.slowKmh}km 以下のときは <b>${Math.floor(c.slowSec / 60)}分${c.slowSec % 60}秒ごとに ${L.yen(c.unit)}</b>（時間距離併用制）</p><p>迎車 <b>${L.yen(c.pickup)}</b>（1 回の乗車につき 1 度だけ）</p><p>深夜早朝 <b>${c.nightPct > 0 ? `${c.nightFrom}時〜${c.nightTo}時は ${c.nightPct}% 増し` : '割増なし'}</b></p><p style="font-size:13px;color:#666">このアプリの料金はシミュレーションです。実際の運賃は車載メーターの表示に従います。</p><div class="actions"><button class="txt" data-a="close">閉じる</button></div>`); }),
    legend: go(() => { cfg.legend = !cfg.legend; saveCfg(); renderRecords(); }),
    ic: go(() => { cfg.ic = !cfg.ic; saveCfg(); drawIc(); if (cfg.ic) toast('IC の位置は目安です。ずれていたら設定から調整できます', 4500); }),
    traffic: go(() => setTraffic(!cfg.traffic)),
  });
}
function setFollowUi() { $('#btnFollow').classList.toggle('on', follow); $('#btnFollow small').textContent = follow ? '追跡中' : '現在地へ'; updateCross(); }
function updateScale() {
  const c = map.getCenter(), z = map.getZoom(); if (!c || !Number.isFinite(z)) return;
  const m = 156543.03392 * Math.cos(c.lat() * Math.PI / 180) / 2 ** z * 60, nice = [10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000].find(x => x >= m) || 100000;
  $('#scale').textContent = nice >= 1000 ? nice / 1000 + 'km' : nice + 'm';
}
function initUi() {
  $('#btnMenu').onclick = showMenu; $('#btnTwo').onclick = twoPointDialog;
  $('#q').addEventListener('keydown', e => { if (e.key === 'Enter') doSearch(); });
  const quick = () => { if (!$('#q').value.trim() && !nav) showQuick(); };
  $('#q').addEventListener('focus', quick); $('#q').addEventListener('input', quick);
  if (!PRO) { document.body.classList.add('free'); $('#q').readOnly = true; $('#q').placeholder = '目的地の検索・ナビ（有料版）'; $('#q').addEventListener('click', () => showUpsell('search')); }
  $('#meter').onclick = e => { const b = e.target.closest('[data-m]'); if (b) pressMeter(b.dataset.m); };
  $('#btnFollow').onclick = () => { follow = !follow; setFollowUi(); if (follow && me) { map.panTo(me); map.setZoom(Math.max(map.getZoom() || 16, 16)); } };
  $('#zin').onclick = () => map.setZoom((map.getZoom() || 16) + 1); $('#zout').onclick = () => map.setZoom((map.getZoom() || 16) - 1);
  // 統計オーバーレイ
  $('#dowSel').innerHTML = '<option value="">全曜日</option>' + L.DOW.map((d, i) => `<option value="${i}">${d}</option>`).join('');
  $('#dowSel').onchange = renderRecords;
  $('#levels').innerHTML = L.DIFF_LEVELS.map(l => `<div class="lv"><i class="dot" style="background:${l.color}"></i>${l.label}</div>`).join('');
  $('#slider').oninput = e => setSlider(+e.target.value, false);
  $('#btnLive').onclick = () => setSlider(nowMin(), true);
  setSlider(nowMin(), true); setInterval(() => { if (live) setSlider(nowMin(), true); }, 30000);
  // 地図
  map.addListener('dragstart', () => { follow = false; setFollowUi(); if (nav) nav.follow = false; $('#results').hidden = true; });
  map.addListener('zoom_changed', updateScale); map.addListener('idle', updateScale);
  map.addListener('center_changed', () => { $('#crossMenu').hidden = true; updateCross(); });
  $('#fFix').onclick = fixActiveFare;
  $('#cross').onclick = () => { $('#crossMenu').hidden = !$('#crossMenu').hidden; $('#crossDist').style.visibility = $('#crossMenu').hidden ? '' : 'hidden'; };
  $('#crossMenu').onclick = e => { const a = e.target.closest('[data-c]')?.dataset.c; if (a) crossAction(a); };
  map.addListener('click', e => { if (nav) return; const p = ll(e.latLng); if (pickResolve) { const r = pickResolve; pickResolve = null; return r(p); } $('#results').hidden = true; if (PRO) setPin(p); }); // 無料版では、地点の情報（住所の取得）とそこからのナビは出さない
  // ナビ中のボタン
  $('#navEnd').onclick = () => endNav('ナビを終了しました');
  $('#navMute').onclick = () => { cfg.voice = !cfg.voice; saveCfg(); $('#navMute').textContent = cfg.voice ? '🔊' : '🔇'; if (!cfg.voice) speechSynthesis?.cancel(); };
  $('#navTraffic').onclick = () => setTraffic(!cfg.traffic); $('#navTraffic').classList.toggle('off', !cfg.traffic);
  $('#navOver').onclick = () => {
    if (!nav) return; nav.follow = !nav.follow;
    if (!nav.follow) { map.moveCamera?.({ tilt: 0, heading: 0 }); const bd = new G.LatLngBounds(); nav.route.path.forEach(p => bd.extend(p)); map.fitBounds(bd, viewPad(120)); } else if (me) navUpdate(me);
  };
  window.addEventListener('pagehide', saveActive);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') meterTick(); else saveActive(); });
  setFollowUi(); updateScale();
}
window.__app = { edition: PRO ? 'pro' : 'free', previewRoute, sync: () => syncTrips(), refreshSub: () => refreshSub(), trips: () => db.all('trips'), get state() { return { account, share, sub, pro: PRO, syncErr, kvErr, favs, shifts, trip, nav, records, me, meter, fare, total: L.fareTotal(fare, FC), fc: FC }; }, onPos: p => onPos(p), cfg };
boot();
