import * as L from '../js/logic.js';
import assert from 'node:assert/strict';
// 距離・方位
const a={lat:34.6975,lng:135.4868}, b={lat:34.6975,lng:135.4978};
assert.ok(Math.abs(L.haversine(a,b)-1005)<15, 'haversine '+L.haversine(a,b));
assert.ok(Math.abs(L.bearing(a,b)-90)<1);
assert.equal(L.angleDiff(350,20),30); assert.equal(L.angleDiff(20,350),-30);
// 時刻差（日付またぎ）と色
assert.equal(L.timeDiffMin('23:50', 10), 20);
assert.equal(L.diffLevel(20).label,'30分以内'); assert.equal(L.diffLevel(200).label,'3時間以上');
assert.equal(L.minToHhmm(737),'12:17');
assert.equal(L.timeBand(new Date(2026,10,24,12,0)).label,'昼ピーク');
// 曲がり角：東へ300m→北へ300m（＝左折1回）。GPSのブレ±3mを混ぜても1回だけ
const pts=[]; let t=0;
for(let i=0;i<=30;i++) pts.push({lat:34.70+(i%2?0.00003:-0.00003), lng:135.50+i*0.00011, t:t+=2000});
for(let i=1;i<=30;i++) pts.push({lat:34.70+i*0.00009, lng:135.50+30*0.00011+(i%2?0.00003:-0.00003), t:t+=2000});
const turns=L.detectTurns(pts);
assert.equal(turns.length,1, JSON.stringify(turns)); assert.equal(turns[0].dir,'左折');
// 測位点の採否
assert.equal(L.acceptPoint(null,{lat:1,lng:1,acc:80,t:0}),false);
assert.equal(L.acceptPoint({lat:34.7,lng:135.5,t:0},{lat:34.7,lng:135.50002,acc:10,t:1000}),false);
assert.equal(L.acceptPoint({lat:34.7,lng:135.5,t:0},{lat:34.7,lng:135.5002,acc:10,t:1000}),true);
// ポリライン復号（Google 公式の例）
const dec=L.decodePolyline('_p~iF~ps|U_ulLnnqC_mqNvxq`@');
assert.deepEqual(dec.map(p=>[+p.lat.toFixed(3),+p.lng.toFixed(3)]),[[38.5,-120.2],[40.7,-120.95],[43.252,-126.453]]);
// 経路上の位置
const path=[a,b,{lat:34.7065,lng:135.4978}], cum=L.cumulative(path);
const n=L.nearestOnPath(path,cum,{lat:34.6977,lng:135.4923});
assert.ok(Math.abs(n.along-502)<15 && n.dist<30 && n.index===0, JSON.stringify(n));
const n2=L.nearestOnPath(path,cum,{lat:34.7020,lng:135.4990},0);
assert.ok(n2.index===1 && n2.dist>80 && n2.dist<130, JSON.stringify(n2));
assert.equal(L.maneuverArrow('TURN_LEFT'),'↰'); assert.equal(L.maneuverArrow('turn-slight-right'),'↗');
assert.ok(L.isTurn('turn-left') && L.isTurn('TURN_RIGHT') && !L.isTurn('TURN_SLIGHT_LEFT') && !L.isTurn('STRAIGHT'));
assert.equal(L.fmtDist(10300),'10km'); assert.equal(L.fmtDist(1234),'1.2km'); assert.equal(L.fmtDist(187),'190m');
assert.equal(L.fmtDur(1800),'30分'); assert.equal(L.fmtDur(5400),'1時間30分');
// 需要エリアと経由地
const recs=[
 {time:'12:00',lat:34.700,lng:135.500,type:'normal',dow:2,address:'A'},{time:'12:10',lat:34.7001,lng:135.5001,type:'normal',dow:2,address:'A'},
 {time:'12:30',lat:34.710,lng:135.510,type:'vip',dow:2,address:'B'},{time:'03:00',lat:34.720,lng:135.520,type:'normal',dow:2,address:'C'},
 {time:'12:00',lat:34.705,lng:135.505,type:'ng',dow:2,address:'D'},{time:'11:00',lat:35.0,lng:135.77,type:'normal',dow:2,address:'遠い'}];
const cells=L.clusterDemand(recs,{dow:2,nowMin:12*60+15});
assert.equal(cells.length,3); assert.equal(cells[0].address,'B'); assert.equal(cells[0].pct,100);
const stops=L.pickStops(cells,{lat:34.699,lng:135.499});
assert.deepEqual(stops.map(s=>s.address),['A','B']);
// CSV 往復（スプレッドシートの形式）
const csv='時刻,住所,緯度,経度,メモ,登録日時\n10:00,京都府京都市左京区吉田本町,35.026244,135.780822,,2026/04/09 11:39\n10:30,"滋賀県大津市螢谷５, 1F",34.967521,135.902632,"メモ ""x""",2026/04/09 11:41\n';
const imp=L.csvToRecords(csv);
assert.equal(imp.length,2); assert.equal(imp[1].address,'滋賀県大津市螢谷５, 1F'); assert.equal(imp[1].memo,'メモ "x"'); assert.equal(imp[0].dow,4);
assert.equal(L.csvToRecords(L.recordsToCsv(imp)).length,2);
console.log('logic: all tests passed');
// サーバーの GPS 需要データ → 需要エリア
{
  const grid={'34703_135492':{'2026112412':9,'2026112413':4,'2026112403':99},'34709_135501':{'2026111712':2},'37367_-122112':{'2026112412':50},'bad':{'x':1}};
  const g=L.gridDemand(grid,{lat:34.6975,lng:135.4868},{dow:2,hour:12});
  assert.equal(g.length,2);                                   // 遠方（カリフォルニア）と壊れたキーは除外
  const a=g.find(c=>c.lat===34.703);
  assert.equal(a.score, 9*1.5 + 4*0.5*1.5);                   // 同じ時刻=1、前後1時間=0.5、同じ曜日は1.5倍、3時のデータは対象外
  const m=L.mergeDemand([{lat:34.70,lng:135.50,n:1,score:1.5,vip:0,address:'記録'}],g);
  assert.equal(m[0].address,'記録'); assert.equal(m[0].pct,100); assert.ok(m[1].gps && m[1].pct===67);
  // 隣り合うマス目だけで経由地を埋めない
  const near=[{lat:34.7000,lng:135.5000,score:5},{lat:34.7010,lng:135.5000,score:4},{lat:34.7100,lng:135.5000,score:3},{lat:34.7200,lng:135.5000,score:2}];
  assert.deepEqual(L.pickStops(near,{lat:34.699,lng:135.5}).map(s=>s.score),[5,3,2]);
}
console.log('logic: cloud demand tests passed');
// ---- 料金メーター ----
{
  const perDeg = L.haversine({ lat: 34.70, lng: 135.50 }, { lat: 34.70, lng: 136.50 });
  const at = (m) => ({ lat: 34.70, lng: 135.50 + m / perDeg });   // 緯度 34.7° で東へ m メートル
  // 時速 36km（10m/秒）で d メートル走る
  const drive = (f, meters, t0 = 0, x0 = 0) => { for (let s = 1; s <= meters / 10; s++) L.fareFix(f, { ...at(x0 + s * 10), t: t0 + s * 1000, spd: 10, acc: 5 }); return f; };
  const start = (x = 0, t = 0) => { const f = L.newFare(); f.started = true; f.lastT = t; f.lastPos = at(x); return f; };
  assert.equal(L.fareMeter(L.newFare()), 0);                                 // 実車前は 0 円
  assert.equal(L.fareMeter(start()), 600);                                   // 実車にした時点で初乗り 600 円
  assert.equal(L.fareMeter(drive(start(), 1190)), 600);                      // 1.2km までは 600 円
  let f = drive(start(), 1210); assert.equal(L.fareMeter(f), 700);           // 1.2km を超えたら 700 円
  f = drive(start(), 1200 + 230); assert.equal(L.fareMeter(f), 700);         // 次の 231m までは 700 円のまま
  f = drive(start(), 1200 + 240); assert.equal(L.fareMeter(f), 800);         // 231m を超えたら 800 円
  f = drive(start(), 5000); assert.equal(L.fareMeter(f), 600 + Math.ceil(3800 / 231) * 100); assert.equal(L.fareMeter(f), 2300);   // 5km で 2,300 円
  assert.ok(Math.abs(f.dist - 5000) < 30, f.dist);
  // 時間距離併用：停車中（測位が来ない）は 1 秒ごとの時計で 85 秒 ＝ 231m ぶん進む
  f = drive(start(), 1200); assert.equal(L.fareMeter(f), 600);
  let t = 120000; for (let s = 1; s <= 84; s++) L.fareTick(f, t + s * 1000);
  assert.equal(L.fareMeter(f), 700);                                         // 初乗り距離ちょうどから少しでも進むと 700 円
  for (let s = 85; s <= 87; s++) L.fareTick(f, t + s * 1000);
  assert.equal(L.fareMeter(f), 800);                                         // 85 秒を超えたら 800 円（時計は 3 秒きざみで反映するので 87 秒の時点）
  for (let s = 88; s <= 171; s++) L.fareTick(f, t + s * 1000);
  assert.equal(L.fareMeter(f), 900);                                         // さらに 85 秒で 900 円
  // 低速走行（時速 7.2km＝2m/秒）は距離ではなく時間で加算する
  f = drive(start(), 1200); t = 120000;
  for (let s = 1; s <= 170; s++) L.fareFix(f, { ...at(1200 + s * 2), t: t + s * 1000, spd: 2, acc: 5 });
  assert.equal(L.fareMeter(f), 600 + Math.ceil(170 / 85 * 231 / 231) * 100); assert.equal(L.fareMeter(f), 800);   // 170 秒＝2 回ぶん（走った 340m では数えない）
  // 停車中の GPS のブレ（速度 0、±3m）は距離に数えない
  f = start(); for (let s = 1; s <= 60; s++) L.fareFix(f, { ...at(s % 2 ? 3 : -3), t: s * 1000, spd: 0, acc: 5 });
  assert.equal(f.dist, 0); assert.equal(L.fareMeter(f), 600);
  // 速度が取れない端末（パソコンなど）：小さなブレは停車、はっきり動けば 距離 ÷ 時間 で判定
  f = start(); for (let s = 1; s <= 60; s++) L.fareFix(f, { ...at(s % 2 ? 3 : -3), t: s * 1000, spd: null, acc: 5 });
  assert.equal(f.dist, 0);
  f = start(); for (let s = 1; s <= 130; s++) L.fareFix(f, { ...at(s * 10), t: s * 1000, spd: null, acc: 5 });
  assert.equal(L.fareMeter(f), 700);
  // 画面を消していた 5 分間に 3km 進んでいた → 平均時速 36km なので距離で加算（時計は 15 秒を超える空白を足さない）
  f = start(); L.fareTick(f, 300000); assert.equal(f.eff, 0);
  L.fareFix(f, { ...at(3000), t: 300000, spd: 10, acc: 5 }); assert.equal(L.fareMeter(f), 600 + Math.ceil(1800 / 231) * 100);
  // 画面を消していた 5 分間、動いていなかった → 時間で加算（300 秒 ≒ 815m ぶん）
  f = start(); L.fareFix(f, { ...at(2), t: 300000, spd: 0, acc: 5 }); assert.equal(L.fareMeter(f), 600); assert.ok(Math.abs(f.eff - 300 * 231 / 85) < 1);
  // GPS が一瞬で 2km 先へ飛んでも距離に数えない（その後の走行は普通に数える）
  f = drive(start(), 500); L.fareFix(f, { ...at(2500), t: 51000, spd: 10, acc: 5 }); assert.ok(Math.abs(f.eff - 500) < 2, f.eff);
  drive(f, 100, 51000, 2500); assert.ok(Math.abs(f.eff - 600) < 2, f.eff);
  // 精度の悪い測位は無視
  f = start(); L.fareFix(f, { ...at(5000), t: 2000, spd: 30, acc: 300 }); assert.equal(f.eff, 0);
  // 迎車料金は 1 回だけ。実車前でも表示される
  f = L.newFare(); f.pickup = true; assert.equal(L.fareTotal(f), 400);
  f = drive(start(), 1210); f.pickup = true; assert.equal(L.fareTotal(f), 1100);
  assert.equal(L.yen(12300), '¥12,300');
  assert.ok(Math.abs(L.fareToNext(start()) - 1200) < 1e-9); assert.ok(Math.abs(L.fareToNext(drive(start(), 1300)) - 131) < 3);
}
console.log('logic: fare tests passed');
// ---- 営業日報と営業分析 ----
{
  const at = (y, mo, d, h, mi = 0) => new Date(y, mo - 1, d, h, mi).getTime();
  const ride = (start, mins, fare, pickup, lat = 34.70, lng = 135.50) => ({ start: { t: start, lat, lng, address: '乗車地' }, end: { t: start + mins * 60000, lat: lat + 0.01, lng, address: '降車地, 1F' }, fare, fareMeter: fare - (pickup ? 400 : 0), pickup, category: pickup ? 'app' : 'street', meterDist: 2000, runSec: mins * 60 });
  const trips = [ride(at(2026, 12, 8, 9), 10, 1200, false), ride(at(2026, 12, 8, 12, 30), 15, 2400, true), ride(at(2026, 12, 8, 23, 50), 20, 1800, false, 34.7001, 135.5001),
                 ride(at(2026, 12, 9, 1, 30), 10, 3000, true, 34.75, 135.55), ride(at(2026, 12, 9, 13), 5, 600, false), { start: { t: at(2026, 12, 9, 14), lat: 34.7, lng: 135.5 }, end: null }];
  // 営業日の区切り：0 時なら 1:30 の乗車は 9 日、4 時にすると前日（8 日）の営業に入る
  assert.equal(L.dayKey(at(2026, 12, 9, 1, 30)), '2026-12-09'); assert.equal(L.dayKey(at(2026, 12, 9, 1, 30), 4), '2026-12-08'); assert.equal(L.dayKey(at(2026, 12, 9, 4), 4), '2026-12-09');
  assert.equal(L.dayLabel('2026-12-08'), '12月8日（火）'); assert.equal(L.shiftDay('2026-12-31', 1), '2027-01-01'); assert.equal(L.shiftDay('2026-03-01', -1), '2026-02-28');
  const d8 = L.filterTrips(trips, { from: '2026-12-08', to: '2026-12-08' }); assert.equal(d8.length, 3);
  const s = L.summarize(d8); assert.deepEqual([s.count, s.sales, s.street.count, s.street.sales, s.app.count, s.app.sales, s.dist], [3, 5400, 2, 3000, 1, 2400, 6000]);
  const s4 = L.summarize(L.filterTrips(trips, { from: '2026-12-08', to: '2026-12-08', startHour: 4 })); assert.deepEqual([s4.count, s4.sales], [4, 8400]);   // 深夜 1:30 の乗車が前日の営業に入る
  assert.equal(L.filterTrips(trips).length, 5);                                              // 降車が無い（記録途中の）ものは数えない
  assert.equal(L.filterTrips(trips, { dow: 2 }).length, 3); assert.equal(L.filterTrips(trips, { band: 'noon' }).length, 2); assert.equal(L.filterTrips(trips, { category: 'app' }).length, 2);
  assert.equal(L.filterTrips(trips, { dow: 3, band: 'late', category: 'app' }).length, 1);
  assert.equal(L.rideCategory({ pickup: true }), 'app'); assert.equal(L.rideCategory({}), 'street');
  const h = L.heatCells(L.filterTrips(trips)); assert.equal(h.length, 2); assert.deepEqual([h[0].n, h[0].pct, h[0].sales, h[1].n, h[1].pct], [4, 100, 6000, 1, 25]);
  const by = L.salesBy(L.filterTrips(trips)); assert.deepEqual([by.hour[9].sales, by.hour[12].sales, by.hour[1].count, by.dow[2].sales, by.dow[3].sales], [1200, 2400, 1, 5400, 3600]);
  const csv = L.reportCsv(d8).split('\n'); assert.equal(csv.length, 5); assert.equal(csv[0], '回,営業日,乗車時刻,降車時刻,乗車場所,降車場所,実車距離km,運賃,迎車料金,合計,乗車区分,決済方法');
  assert.equal(csv[2], '2,2026-12-08,12:30,12:45,乗車地,"降車地, 1F",2.00,2000,400,2400,アプリ,'); assert.ok(csv[4].startsWith('合計,') && csv[4].endsWith('3回,'));
}
console.log('logic: report tests passed');
// ---- 料金の地域切替と自由設定 ----
{
  const run = (c, m) => { const f = L.newFare(); f.started = true; f.eff = m; return L.fareMeter(f, c); };
  const osaka = L.fareConfig({}), tokyo = L.fareConfig({ preset: 'tokyo' });
  assert.deepEqual([osaka.name, osaka.base, osaka.baseDist, osaka.unitDist, osaka.pickup], ['大阪', 600, 1200, 231, 400]);
  assert.deepEqual([tokyo.base, tokyo.baseDist, tokyo.unitDist, tokyo.slowSec], [500, 1000, 232, 85]);
  assert.deepEqual([run(tokyo, 0), run(tokyo, 1000), run(tokyo, 1001), run(tokyo, 1232), run(tokyo, 1233)], [500, 500, 600, 600, 700]);   // 1.0km までは 500 円、超えたら 232m までごとに 100 円
  assert.deepEqual([run(osaka, 1200), run(osaka, 1201)], [600, 700]);
  assert.equal(L.fareConfig({ preset: 'tokyo', pickup: '500' }).pickup, 500); assert.equal(L.fareConfig({ preset: 'tokyo', pickup: '' }).pickup, 400);   // 迎車料金だけ上書きできる
  assert.equal(L.fareConfig({ preset: 'nowhere' }).name, '大阪');                                                      // 知らない地域は標準に戻す
  const cu = L.fareConfig({ preset: 'custom', custom: { base: '700', baseDist: 1500, unit: 90, unitDist: 0, slowSec: 'abc', pickup: -5 } });
  assert.deepEqual([cu.name, cu.base, cu.baseDist, cu.unit, cu.unitDist, cu.slowSec, cu.pickup], ['自由設定', 700, 1500, 90, 231, 85, 400]);   // 0 や文字、マイナスは標準の値に戻す
  assert.deepEqual([run(cu, 1500), run(cu, 1501)], [700, 790]);
  const f = L.newFare(); f.started = true; f.pickup = true; assert.equal(L.fareTotal(f, L.fareConfig({ preset: 'tokyo', pickup: 500 })), 1000);
}
console.log('logic: fare preset tests passed');
// ---- 業務記録の記載事項、金額の修正、手取りの見込み ----
{
  const T = (h, m) => new Date(2026, 11, 21, h, m).getTime();
  const rides = [
    { start: { t: T(9, 0), address: '梅田' }, end: { t: T(9, 20), address: '難波' }, meterDist: 4000, fare: 1900, fareMeter: 1900, payMethod: '現金' },
    { start: { t: T(10, 0), address: '難波' }, end: { t: T(10, 30), address: '天王寺' }, meterDist: 5000, fare: 3000, fareEst: 2700, fareMeter: 2300, pickup: true, category: 'app', payMethod: 'アプリ決済' },   // 合計を 2,700 → 3,000 円に直した乗車
  ];
  assert.deepEqual(L.fareParts(rides[0]), { total: 1900, pickup: 0, meter: 1900, edited: false });
  assert.deepEqual(L.fareParts(rides[1]), { total: 3000, pickup: 400, meter: 2600, edited: true });                         // 迎車料金はそのまま、差額は運賃に入れる
  assert.deepEqual(L.fareParts({ fare: 2400, fareMeter: 2000, pickup: true }), { total: 2400, pickup: 400, meter: 2000, edited: false });   // 以前の記録（fareEst なし）もそのまま読める
  // 手取りの見込み：（売上 ÷ 1.1 − アプリ手数料）× 歩合率
  assert.equal(L.takeHome(rides, {}), null); assert.equal(L.takeHome(rides, { rate: 0 }), null);                             // 歩合率が無ければ出さない
  assert.deepEqual(L.takeHome(rides, { rate: 60 }), { sales: 4900, fee: 0, base: 4455, pay: 2673, rate: 60 });
  assert.deepEqual(L.takeHome(rides, { rate: 60, taxEx: false, appFee: 10 }), { sales: 4900, fee: 300, base: 4600, pay: 2760, rate: 60 });
  assert.equal(L.takeHome(rides, { rate: 250 }).rate, 100);
  // 記載事項のチェック
  const meta = { company: 'テスト交通', driver: '山田太郎', car: 'なにわ 500 あ 12-34' };
  const shift = { start: { t: T(8, 30), address: '営業所', odo: 120000 }, end: { t: T(18, 0), address: '営業所', odo: 120185 }, breaks: [{ s: T(12, 0), e: T(12, 45), address: '中之島' }], incident: '' };
  assert.deepEqual(L.reportMissing(meta, shift), []); assert.equal(L.odoDist(shift), 185);
  assert.deepEqual(L.reportMissing({}, {}), ['運転者の氏名', '車両の登録番号', '業務開始の日時', '業務開始の地点', '業務開始時の走行距離計', '業務終了の日時', '業務終了の地点', '業務終了時の走行距離計']);
  assert.deepEqual(L.reportMissing(meta, { ...shift, end: { t: T(18, 0), address: '営業所', odo: '' }, breaks: [{ s: T(12, 0), address: '中之島' }] }), ['業務終了時の走行距離計', '休憩・仮眠の終了時刻または地点']);
  assert.equal(L.odoDist({ start: { odo: 100 }, end: { odo: 90 } }), null); assert.equal(L.odoDist({ start: { odo: 0 }, end: { odo: 12.5 } }), 12.5);
  const c = L.reportCsv(rides, 0, meta, shift, '2026-12-21').split('\n');
  assert.equal(c[0], '業務記録（乗務日報）'); assert.equal(c[1], '営業日,2026-12-21'); assert.equal(c[3], '運転者の氏名,山田太郎'); assert.equal(c[4], '車両の登録番号,なにわ 500 あ 12-34');
  assert.equal(c[6], '業務開始,2026-12-21 08:30,営業所,120000'); assert.equal(c[7], '業務終了,2026-12-21 18:00,営業所,120185'); assert.equal(c[8], '業務に従事した距離km,185');
  assert.equal(c[10], '休憩・仮眠1,2026-12-21 12:00〜12:45,中之島'); assert.equal(c[13], '事故・著しい遅延などの異常（概要と原因）,なし');
  const r0 = c.indexOf('旅客が乗車した区間'); assert.ok(c[r0 + 1].startsWith('回,営業日,乗車時刻'));
  assert.equal(c[r0 + 3], '2,2026-12-21,10:00,10:30,難波,天王寺,5.00,2600,400,3000,アプリ,アプリ決済'); assert.equal(c[r0 + 4], '合計,,,,,,9.00,,,4900,2回,');
}
console.log('logic: report / take-home tests passed');
// ---- ナビの案内表示：名前の取り出し、高速の案内、曲がり角の概略図 ----
const near = (v, want, tol) => assert.ok(Math.abs(v - want) <= tol, `${v} は ${want} ± ${tol} のはず`);
{
  const n = t => { const r = L.stepName(t); return [r.name, r.kind]; };
  assert.deepEqual(n('南平台（交差点）を右折して 国道246号 に入る'), ['南平台', 'cross']);
  assert.deepEqual(n('福島西通 交差点 を左折する'), ['福島西通', 'cross']);
  assert.deepEqual(n('右側の出口 横浜港北 JCT を使って 第三京浜道路 に入る'), ['横浜港北JCT', 'jct']);
  assert.deepEqual(n('都筑ＩＣ 出口を 国道466号 方面に向かって進む'), ['都筑IC', 'ic']);
  assert.deepEqual(n('福島出入口 から 阪神高速11号池田線 に入る'), ['福島出入口', 'ic']);
  assert.deepEqual(n('東京料金所 を通過する'), ['東京料金所', 'toll']);
  assert.deepEqual(n('右折して なにわ筋 に入る'), ['なにわ筋', 'road']);
  assert.deepEqual(n('斜め左方向に曲がり 新宿 方面に進む'), ['新宿', 'road']);
  assert.deepEqual(n('直進する'), ['', '']); assert.deepEqual(n(''), ['', '']);
  assert.equal(L.isHighwayStep({ text: '羽沢 IC を出る' }), true); assert.equal(L.isHighwayStep({ text: '左折して 阪神高速3号神戸線 に入る' }), true); assert.equal(L.isHighwayStep({ text: '右折して なにわ筋 に入る' }), false); assert.equal(L.isHighwayStep(null), false);
  const steps = [{ text: '出発', end: 500 }, { text: '左折して 国道1号 に入る', end: 2000 }, { text: '都筑 IC から 第三京浜道路 に入る', end: 6400, man: 'RAMP_LEFT' }, { text: '横浜港北 JCT を 横浜新道 方面へ', end: 10400, man: 'FORK_LEFT' },
    { text: '横浜港北 JCT を右へ', end: 10500 }, { text: '羽沢 IC 出口を出る', end: 14400, man: 'RAMP_LEFT' }, { text: '右折して 環状2号 に入る', end: 15000 }, { text: '保土ヶ谷 IC', end: 99000 }];
  assert.deepEqual(L.highwayAhead(steps, 0, 800).map(x => [x.name, Math.round(x.dist)]), [['都筑IC', 1200], ['横浜港北JCT', 5600], ['羽沢IC', 9700]]);   // 同じ名前が続いても 1 回だけ
  assert.deepEqual(L.highwayAhead(steps, 3, 7000).map(x => x.name), ['横浜港北JCT', '羽沢IC', '保土ヶ谷IC']); assert.deepEqual(L.highwayAhead(steps, 3, 7000, 3, 5000).map(x => x.name), ['横浜港北JCT', '羽沢IC']); assert.deepEqual(L.highwayAhead(steps, 6, 14500).map(x => [x.name, x.dist]), [['保土ヶ谷IC', 500]]); assert.deepEqual(L.highwayAhead(steps, 7, 20000), []);
  // 北へ 200m 進んで東（右）へ曲がる経路
  const o = { lat: 34.7, lng: 135.5 }, north = { lat: o.lat + 200 / 110540, lng: o.lng }, east = { lat: north.lat, lng: o.lng + 200 / (Math.cos(34.7 * Math.PI / 180) * 111320) };
  const path = [o, north, east], cum = L.cumulative(path);
  near(L.haversine(L.pointAt(path, cum, 100), { lat: o.lat + 100 / 110540, lng: o.lng }), 0, 1.5); near(L.haversine(L.pointAt(path, cum, 9999), east), 0, 0.01); near(L.haversine(L.pointAt(path, cum, -5), o), 0, 0.01);
  const sk = L.turnSketch(path, cum, cum[1]); assert.equal(sk.length, 3);
  near(sk[0][0], 110, 0.5); near(sk[0][1], 78 + 90 * 0.62, 1);       // 手前は真下から
  near(sk[1][0], 110, 0.5); near(sk[1][1], 78, 0.5);                 // 曲がる地点が図の中心
  near(sk[2][0], 110 + 70 * 0.62, 1); near(sk[2][1], 78, 1);         // 右へ抜ける
  const left = L.turnSketch([o, north, { lat: north.lat, lng: 2 * o.lng - east.lng }], L.cumulative([o, north, { lat: north.lat, lng: 2 * o.lng - east.lng }]), cum[1]); assert.ok(left[2][0] < 110 - 40);   // 左折は左へ
  const south = [north, o, { lat: o.lat, lng: east.lng }], sk2 = L.turnSketch(south, L.cumulative(south), 200); near(sk2[0][1], 78 + 56, 1.5); assert.ok(sk2[2][0] < 110 - 40);   // 南向きに走って東へ曲がるのは左折
}
console.log('logic: nav guide tests passed');
// ---- 深夜早朝割増 ----
{
  const at = (h, m = 0, s = 0) => new Date(2026, 11, 21, h, m, s).getTime();
  const osaka = L.fareConfig({}), off = L.fareConfig({ night: false });
  assert.deepEqual([osaka.nightPct, osaka.nightFrom, osaka.nightTo, off.nightPct], [20, 22, 5, 0]);
  assert.deepEqual([21, 22, 23, 0, 4, 5, 12].map(h => L.isNight(at(h), osaka)), [false, true, true, true, true, false, false]);
  assert.equal(L.isNight(at(23), off), false); assert.equal(L.isNight(at(23), L.FARE), false);                                  // 割増の設定が無い料金表では、かからない
  assert.equal(L.isNight(at(3), { nightPct: 20, nightFrom: 1, nightTo: 4 }), true); assert.equal(L.isNight(at(5), { nightPct: 20, nightFrom: 1, nightTo: 4 }), false);
  // 時速 36km で 2,400m 走る（10m/秒 × 240 秒）。昼は 600 + ceil(1200/231)=6 回 → 1,200 円。夜は 2,880m 相当 → 600 + ceil(1680/231)=8 回 → 1,400 円
  const drive = (h, c) => { const f = L.newFare(); f.started = true; f.lastT = at(h); f.lastPos = { lat: 34.7, lng: 135.5 }; for (let i = 1; i <= 240; i++) L.fareFix(f, { lat: 34.7, lng: 135.5 + i * 10 / 91290, t: at(h, 0, i), spd: 10, acc: 5 }, c); return f; };
  const day = drive(12, osaka), night = drive(23, osaka), nightOff = drive(23, off);
  assert.equal(L.fareMeter(day, osaka), 1200); assert.equal(L.fareMeter(night, osaka), 1400); assert.equal(L.fareMeter(nightOff, off), 1200);
  assert.ok(Math.abs(night.dist - day.dist) < 1 && Math.abs(night.eff - day.eff * 1.2) < 1); assert.equal(night.night, true); assert.equal(day.night, undefined);   // 走った距離の表示は変わらない
  // 停車中の時間加算も同じ割合で増える：85 秒 → 231m 相当、夜は 277.2m 相当
  const wait = (h, c) => { const f = L.newFare(); f.started = true; f.lastT = at(h); for (let i = 1; i <= 17; i++) L.fareTick(f, at(h, 0, i * 5), c); return f.eff; };
  assert.ok(Math.abs(wait(12, osaka) - 231) < 0.01 && Math.abs(wait(2, osaka) - 277.2) < 0.01);
  // 22 時をまたぐ乗車は、またいだ後の分だけ割増
  const f = L.newFare(); f.started = true; f.lastT = at(21, 58); f.lastPos = { lat: 34.7, lng: 135.5 };
  for (let i = 1; i <= 240; i++) L.fareFix(f, { lat: 34.7, lng: 135.5 + i * 10 / 91290, t: at(21, 58, i), spd: 10, acc: 5 }, osaka);
  assert.ok(Math.abs(f.eff - (1200 + 1200 * 1.2)) < 15, f.eff);
  const cu = L.fareConfig({ preset: 'custom', custom: { nightPct: 30, nightFrom: 23, nightTo: 4 } }); assert.deepEqual([cu.nightPct, cu.nightFrom, cu.nightTo], [30, 23, 4]);
  assert.equal(L.fareConfig({ preset: 'custom', custom: { nightPct: 0 } }).nightPct, 0);
}
console.log('logic: night surcharge tests passed');
