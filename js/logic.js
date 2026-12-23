// 地図やブラウザに依存しない計算ロジック（Node でも単体テストできる）
const R = 6371000, rad = d => d * Math.PI / 180, deg = r => r * 180 / Math.PI;

export function haversine(a, b) {
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}
export function bearing(a, b) {
  const y = Math.sin(rad(b.lng - a.lng)) * Math.cos(rad(b.lat));
  const x = Math.cos(rad(a.lat)) * Math.sin(rad(b.lat)) - Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(rad(b.lng - a.lng));
  return (deg(Math.atan2(y, x)) + 360) % 360;
}
export const angleDiff = (a, b) => ((b - a + 540) % 360) - 180; // -180..180（+は右）
export function pathDistance(pts) {
  let d = 0;
  for (let i = 1; i < pts.length; i++) d += haversine(pts[i - 1], pts[i]);
  return d;
}

// ---- 時刻・需要の色分け ----
export const hhmmToMin = s => { const [h, m] = String(s).split(':').map(Number); return (h * 60 + (m || 0)) % 1440; };
export const minToHhmm = m => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(Math.round(m) % 60).padStart(2, '0')}`;
export function timeDiffMin(hhmm, nowMin) { // 日付またぎを考慮した差（分）
  const d = Math.abs(hhmmToMin(hhmm) - nowMin);
  return Math.min(d, 1440 - d);
}
export const DIFF_LEVELS = [
  { max: 30, color: '#e53935', label: '30分以内' },
  { max: 60, color: '#fb8c00', label: '〜1時間' },
  { max: 120, color: '#fdd835', label: '〜2時間' },
  { max: 180, color: '#43a047', label: '〜3時間' },
  { max: Infinity, color: '#1e88e5', label: '3時間以上' },
];
export const diffLevel = min => DIFF_LEVELS.find(l => min <= l.max);

export const BANDS = [
  { key: 'late', label: '深夜', from: 0, to: 5 }, { key: 'dawn', label: '早朝', from: 5, to: 7 },
  { key: 'am', label: '朝ピーク', from: 7, to: 11 }, { key: 'noon', label: '昼ピーク', from: 11, to: 14 },
  { key: 'pm', label: '午後', from: 14, to: 17 }, { key: 'eve', label: '夕ピーク', from: 17, to: 20 },
  { key: 'night', label: '夜', from: 20, to: 24 },
];
export const timeBand = d => BANDS.find(b => d.getHours() >= b.from && d.getHours() < b.to);
export const DOW = ['日曜日', '月曜日', '火曜日', '水曜日', '木曜日', '金曜日', '土曜日'];

// ---- 走行ログ：曲がり角の検出 ----
// GPS のブレを曲がり角と誤認しないよう、25m 以上離れた点どうしで方位を比べ、
// 40°以上変わった地点だけをイベントにする。
export function detectTurns(pts, { minSeg = 25, minAngle = 40 } = {}) {
  const key = [];
  for (const p of pts) if (!key.length || haversine(key[key.length - 1], p) >= minSeg) key.push(p);
  const out = [];
  for (let i = 1; i < key.length - 1; i++) {
    const d = angleDiff(bearing(key[i - 1], key[i]), bearing(key[i], key[i + 1]));
    if (Math.abs(d) >= minAngle) {
      const last = out[out.length - 1];
      if (last && haversine(last, key[i]) < minSeg * 1.5) continue; // 同じ交差点の重複を除く
      out.push({ lat: key[i].lat, lng: key[i].lng, t: key[i].t, dir: d > 0 ? '右折' : '左折', angle: Math.round(d) });
    }
  }
  return out;
}
// 記録する価値のある測位点か（精度が悪い点・ほぼ動いていない点を捨てる）
export function acceptPoint(prev, p, { maxAcc = 50, minMove = 8, maxGap = 15000 } = {}) {
  if (p.acc != null && p.acc > maxAcc) return false;
  if (!prev) return true;
  return haversine(prev, p) >= minMove || p.t - prev.t >= maxGap;
}

// ---- ナビ：経路上の現在位置 ----
export function decodePolyline(str) {
  const out = []; let i = 0, lat = 0, lng = 0;
  while (i < str.length) {
    for (const k of [0, 1]) {
      let shift = 0, result = 0, b;
      do { b = str.charCodeAt(i++) - 63; result |= (b & 31) << shift; shift += 5; } while (b >= 32);
      const d = result & 1 ? ~(result >> 1) : result >> 1;
      if (k === 0) lat += d; else lng += d;
    }
    out.push({ lat: lat / 1e5, lng: lng / 1e5 });
  }
  return out;
}
export function cumulative(path) {
  const c = [0];
  for (let i = 1; i < path.length; i++) c.push(c[i - 1] + haversine(path[i - 1], path[i]));
  return c;
}
// 経路上で p に最も近い点。from 以降の区間だけを探す（逆戻りを防ぐ）。
export function nearestOnPath(path, cum, p, from = 0, window = 400) {
  let best = { dist: Infinity, index: from, along: cum[from] || 0, point: path[from] };
  const end = Math.min(path.length - 1, from + window);
  const kx = Math.cos(rad(p.lat)) * 111320, ky = 110540;
  for (let i = Math.max(0, from - 2); i < end; i++) {
    const a = path[i], b = path[i + 1];
    const ax = (a.lng - p.lng) * kx, ay = (a.lat - p.lat) * ky, bx = (b.lng - p.lng) * kx, by = (b.lat - p.lat) * ky;
    const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
    const t = len2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
    const d = Math.hypot(ax + t * dx, ay + t * dy);
    if (d < best.dist) best = {
      dist: d, index: i, along: cum[i] + t * (cum[i + 1] - cum[i]),
      point: { lat: a.lat + t * (b.lat - a.lat), lng: a.lng + t * (b.lng - a.lng) },
      heading: bearing(a, b),
    };
  }
  return best;
}
export function normManeuver(m) { return String(m || '').toUpperCase().replace(/-/g, '_'); }
// ---- ナビの案内表示 ----
// 案内文から、交差点・IC・JCT などの名前を取り出す。取れないときは、入る道路の名前。
const NAME = '([^\\s　、。「」（）()]+?)';
export function stepName(text = '') {
  const t = String(text).replace(/[\s　]+/g, ' ');
  let m;
  if ((m = t.match(new RegExp(NAME + ' ?[（(]交差点[）)]'))) || (m = t.match(new RegExp(NAME + ' ?交差点')))) return { name: m[1], kind: 'cross' };
  if ((m = t.match(new RegExp(NAME + ' ?(?:ＪＣＴ|JCT|ジャンクション)', 'i')))) return { name: m[1] + 'JCT', kind: 'jct' };
  if ((m = t.match(new RegExp(NAME + ' ?(?:ＩＣ|IC|インターチェンジ)', 'i')))) return { name: m[1] + 'IC', kind: 'ic' };
  if ((m = t.match(new RegExp(NAME + ' ?(出入口|ランプ|料金所)')))) return { name: m[1] + m[2], kind: m[2] === '料金所' ? 'toll' : 'ic' };
  if ((m = t.match(new RegExp(NAME + ' ?(?:ＰＡ|PA|ＳＡ|SA)(?![A-Za-z])')))) return { name: m[0].replace(' ', ''), kind: 'rest' };
  if ((m = t.match(new RegExp(NAME + ' ?(?:に入る|方面)')))) return { name: m[1], kind: 'road' };
  return { name: '', kind: '' };
}
export const isHighwayStep = s => !!s && (/^(jct|ic|toll|rest)$/.test(stepName(s.text).kind) || /高速|自動車道|有料道路/.test(s.text || ''));
// 経路の先にある IC・JCT・料金所（経路が出入りや分岐をする地点）を、近い順に挙げる。通過するだけの IC は案内文に出ないので含まれない。
export function highwayAhead(steps, i, along, max = 3, within = 60000) {
  const out = [];
  for (let k = i + 1; k < steps.length && out.length < max; k++) {
    const n = stepName(steps[k].text), d = steps[k - 1].end - along;
    if (d > within) break;
    if (d >= 0 && /^(jct|ic|toll|rest)$/.test(n.kind) && out[out.length - 1]?.name !== n.name) out.push({ name: n.name, kind: n.kind, dist: d, man: steps[k].man });
  }
  return out;
}
// 経路の上で、始点から d メートル進んだ地点
export function pointAt(path, cum, d) {
  if (d <= 0) return path[0]; const last = cum.length - 1; if (d >= cum[last]) return path[last];
  let lo = 0, hi = last; while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (cum[mid] <= d) lo = mid; else hi = mid; }
  const f = (d - cum[lo]) / ((cum[hi] - cum[lo]) || 1);
  return { lat: path[lo].lat + (path[hi].lat - path[lo].lat) * f, lng: path[lo].lng + (path[hi].lng - path[lo].lng) * f };
}
// 曲がり角の概略図：曲がる地点（at メートル地点）を中心に、手前 back m から先 fwd m までの経路の形を、進む向きを上にした図の座標で返す。
// 車線や交差する道の情報は無いので、経路の形だけを描く。
export function turnSketch(path, cum, at, { back = 90, fwd = 70, cx = 110, cy = 78, scale = 0.62 } = {}) {
  const a = Math.max(0, at - back), b = Math.min(cum[cum.length - 1], at + fwd), o = pointAt(path, cum, at);
  const raw = [pointAt(path, cum, a)]; for (let i = 0; i < path.length; i++) if (cum[i] > a && cum[i] < b) raw.push(path[i]); raw.push(pointAt(path, cum, b));
  const h = rad(bearing(pointAt(path, cum, Math.max(0, at - 35)), pointAt(path, cum, Math.max(0.1, at - 3)))), kx = Math.cos(rad(o.lat)) * 111320, ky = 110540;
  return raw.map(p => { const dx = (p.lng - o.lng) * kx, dy = (p.lat - o.lat) * ky; return [cx + (dx * Math.cos(h) - dy * Math.sin(h)) * scale, cy - (dx * Math.sin(h) + dy * Math.cos(h)) * scale]; });
}
export function maneuverArrow(m) {
  m = normManeuver(m);
  if (m.includes('UTURN')) return '↶';
  if (m.includes('ROUNDABOUT')) return '⟳';
  if (m.includes('SLIGHT_LEFT') || m.includes('FORK_LEFT') || m.includes('RAMP_LEFT') || m.includes('KEEP_LEFT')) return '↖';
  if (m.includes('SLIGHT_RIGHT') || m.includes('FORK_RIGHT') || m.includes('RAMP_RIGHT') || m.includes('KEEP_RIGHT')) return '↗';
  if (m.includes('LEFT')) return '↰';
  if (m.includes('RIGHT')) return '↱';
  if (m.includes('MERGE')) return '⤴';
  return '↑';
}
export const isTurn = m => /(^|_)TURN_(LEFT|RIGHT|SHARP)/.test(normManeuver(m)) || /UTURN/.test(normManeuver(m));
export function fmtDist(m) { return m >= 1000 ? `${(m / 1000).toFixed(m >= 10000 ? 0 : 1)}km` : `${Math.max(10, Math.round(m / 10) * 10)}m`; }
export function fmtDur(sec) { const m = Math.round(sec / 60); return m >= 60 ? `${Math.floor(m / 60)}時間${m % 60}分` : `${Math.max(1, m)}分`; }

// ---- 探索ナビ：配車記録から需要エリアを作る ----
// 約 250m のマス目にまとめ、曜日と時間帯が近い記録ほど高く点数化する。
export function clusterDemand(records, { dow, nowMin, cell = 0.0025 } = {}) {
  const cells = new Map();
  for (const r of records) {
    if (r.type === 'ng') continue;
    const diff = timeDiffMin(r.time, nowMin);
    if (diff > 180) continue;
    let w = diff <= 30 ? 1 : diff <= 60 ? 0.7 : diff <= 120 ? 0.4 : 0.2;
    if (dow != null && r.dow === dow) w *= 1.5;
    if (r.type === 'vip') w *= 3;
    const k = `${Math.round(r.lat / cell)}:${Math.round(r.lng / cell)}`;
    const c = cells.get(k) || { lat: 0, lng: 0, n: 0, score: 0, vip: 0, address: r.address };
    c.lat += r.lat; c.lng += r.lng; c.n++; c.score += w; if (r.type === 'vip') c.vip++;
    cells.set(k, c);
  }
  const list = [...cells.values()].map(c => ({ ...c, lat: c.lat / c.n, lng: c.lng / c.n })).sort((a, b) => b.score - a.score);
  const top = list[0]?.score || 1;
  return list.map(c => ({ ...c, pct: Math.round(c.score / top * 100) }));
}
// 現在地から maxKm 以内の上位エリアを n 箇所選び、近い順に並べる。offset を変えると別案になる。
// 隣り合うマス目ばかり選ばないよう、選ぶエリアどうしは minSep 以上離す。
export function pickStops(cells, origin, { n = 3, maxKm = 6, offset = 0, minSep = 400 } = {}) {
  const near = cells.filter(c => haversine(origin, c) <= maxKm * 1000);
  const pick = from => {
    const ch = [];
    for (const c of near.slice(from)) { if (ch.every(x => haversine(x, c) >= minSep)) ch.push(c); if (ch.length === n) break; }
    return ch;
  };
  let chosen = pick(offset); if (offset && chosen.length < n) chosen = pick(0);
  const order = []; let cur = origin; const rest = [...chosen];
  while (rest.length) {
    rest.sort((a, b) => haversine(cur, a) - haversine(cur, b));
    cur = rest.shift(); order.push(cur);
  }
  return order;
}
// サーバーに蓄積された GPS の需要データ（約110mのマス目 × 「年月日時」ごとの回数）から、
// いまの時刻（前後1時間）に近い回数を点数にする。曜日が同じなら 1.5 倍。
export function gridDemand(grid, origin, { dow, hour, maxKm = 6 } = {}) {
  const out = [];
  for (const [k, stamps] of Object.entries(grid || {})) {
    const [a, b] = k.split('_').map(Number), c = { lat: a / 1000, lng: b / 1000 };
    if (!isFinite(c.lat) || !isFinite(c.lng) || haversine(origin, c) > maxKm * 1000) continue;
    let score = 0, n = 0;
    for (const [st, cnt] of Object.entries(stamps || {})) {
      if (!/^\d{10}$/.test(st) || typeof cnt !== 'number') continue;
      const h = +st.slice(8), dh = Math.min(Math.abs(h - hour), 24 - Math.abs(h - hour));
      if (dh > 1) continue;
      const day = new Date(+st.slice(0, 4), +st.slice(4, 6) - 1, +st.slice(6, 8)).getDay();
      score += cnt * (dh === 0 ? 1 : 0.5) * (day === dow ? 1.5 : 1); n += cnt;
    }
    if (score > 0) out.push({ ...c, n, score, gps: true, vip: 0, address: '' });
  }
  return out;
}
// 配車記録のエリアと GPS のエリアを 1 つの順位にまとめる。実際の配車記録のほうを重く見る。
export function mergeDemand(recCells, gpsCells) {
  const gmax = gpsCells.reduce((m, c) => Math.max(m, c.score), 1);
  const all = [...recCells, ...gpsCells.map(c => ({ ...c, score: c.score / gmax }))].sort((a, b) => b.score - a.score);
  const top = all[0]?.score || 1;
  return all.map(c => ({ ...c, pct: Math.round(c.score / top * 100) }));
}

// ---- 配車記録の CSV（スプレッドシート「taxi乗車記録」と同じ列順）----
const HEAD = ['時刻', '住所', '緯度', '経度', 'メモ', '登録日時', '種別'];
const esc = v => /[",\n]/.test(String(v ?? '')) ? `"${String(v).replace(/"/g, '""')}"` : String(v ?? '');
export function recordsToCsv(recs) {
  return [HEAD.join(','), ...recs.map(r => [r.time, r.address, r.lat, r.lng, r.memo, r.createdAt, r.type].map(esc).join(','))].join('\n');
}
export function parseCsv(text) {
  const rows = []; let row = [], cur = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"' && text[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch; }
    else if (ch === '"') q = true;
    else if (ch === ',' || ch === '\t') { row.push(cur); cur = ''; }
    else if (ch === '\n') { row.push(cur); rows.push(row); row = []; cur = ''; }
    else if (ch !== '\r') cur += ch;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  return rows;
}
export function csvToRecords(text) {
  const out = [];
  for (const r of parseCsv(text)) {
    const lat = parseFloat(r[2]), lng = parseFloat(r[3]);
    if (!/^\d{1,2}:\d{2}/.test(r[0] || '') || !isFinite(lat) || !isFinite(lng)) continue; // 見出し行や空行を飛ばす
    const created = r[5] ? new Date(String(r[5]).replace(/\//g, '-').replace(' ', 'T')) : new Date();
    const d = isNaN(created) ? new Date() : created;
    out.push({
      id: 'r' + d.getTime() + Math.random().toString(36).slice(2, 6), time: r[0].slice(0, 5).padStart(5, '0'),
      address: r[1] || '', lat, lng, memo: r[4] || '', createdAt: d.toISOString(), dow: d.getDay(),
      type: ['vip', 'ng'].includes(r[6]) ? r[6] : 'normal', reasons: [], age: '', drop: null,
    });
  }
  return out;
}

// ---- 料金メーター ----
// 運賃の設定。料金改定や地域ごとの違いは、この値を差し替えれば対応できる。
export const FARE = {
  base: 600,        // 初乗り運賃（円）
  baseDist: 1200,   // 初乗り距離（m）
  unit: 100,        // 加算額（円）
  unitDist: 231,    // 加算距離（m）
  slowKmh: 10,      // この速度以下は時間で加算（時間距離併用制）
  slowSec: 85,      // 低速時に加算額 1 回ぶんとなる時間（秒）＝1分25秒
  pickup: 400,      // 迎車料金（円）
};
// 地域ごとの料金表（普通車・上限運賃）。料金改定があったらここを直す。迎車料金は会社ごとに違うので、設定で上書きできる。
export const FARE_PRESETS = {
  osaka: { name: '大阪', ...FARE, nightPct: 20, nightFrom: 22, nightTo: 5 },
  tokyo: { name: '東京（23区・武蔵野市・三鷹市）', base: 500, baseDist: 1000, unit: 100, unitDist: 232, slowKmh: 10, slowSec: 85, pickup: 400, nightPct: 20, nightFrom: 22, nightTo: 5 }, // 2026年4月20日改定
};
export const FARE_FIELDS = [ // 自由設定で入力できる項目：[キー, 最小, 最大]
  ['base', 0, 100000], ['baseDist', 1, 100000], ['unit', 1, 100000], ['unitDist', 1, 100000], ['slowKmh', 0, 100], ['slowSec', 1, 3600], ['pickup', 0, 100000], ['nightPct', 0, 100], ['nightFrom', 0, 23], ['nightTo', 0, 23],
];
// 設定（sel = { preset, custom, pickup }）から、実際に使う料金表を作る。おかしな値は標準の値に戻す。
export function fareConfig(sel = {}) {
  const ok = (v, lo, hi) => v !== '' && v != null && Number.isFinite(+v) && +v >= lo && +v <= hi;
  if (sel.preset === 'custom') {
    const c = { name: '自由設定', ...FARE, nightPct: 20, nightFrom: 22, nightTo: 5 };
    for (const [k, lo, hi] of FARE_FIELDS) if (ok(sel.custom?.[k], lo, hi)) c[k] = +sel.custom[k];
    return c;
  }
  const c = { ...(FARE_PRESETS[sel.preset] || FARE_PRESETS.osaka) };
  if (ok(sel.pickup, 0, 100000)) c.pickup = +sel.pickup;
  if (sel.night === false) c.nightPct = 0; // 深夜早朝割増を廃止している会社
  return c;
}
export const newFare = () => ({ eff: 0, dist: 0, slowSec: 0, runSec: 0, pickup: false, started: false, lastT: null, lastPos: null });

// 車載メーターと同じ考え方で、低速・停車中の時間を距離に換算して 1 つの「換算距離」に積む。
// 速度が slowKmh を超えていれば実際の距離を、以下なら 時間 × (加算距離 ÷ slowSec) を足す。
// 深夜早朝割増：その時間帯は、距離と時間を割増のぶんだけ多く数える（車載メーターが加算距離・時間を短くするのと同じ結果になる）。
export function isNight(t, c = FARE) {
  if (!(+c.nightPct > 0)) return false;
  const h = new Date(t).getHours(), a = +c.nightFrom, b = +c.nightTo;
  return a === b ? false : a < b ? h >= a && h < b : h >= a || h < b;
}
const nightX = (f, t, c) => { if (!isNight(t, c)) return 1; f.night = true; return 1 + c.nightPct / 100; };
function addSlow(f, dt, c, x = 1) { f.eff += dt * c.unitDist / c.slowSec * x; f.slowSec += dt; f.runSec += dt; }

// 測位があったとき：前回からの距離と時間を料金に反映する。
export function fareFix(f, p, c = FARE) {
  if (!f.started || f.lastT == null) return f;
  if (p.acc != null && p.acc > 50) return f;                    // 精度の悪い測位は使わない（時間は fareTick が進める）
  const dt = (p.t - f.lastT) / 1000;
  if (dt <= 0) return f;
  const d = f.lastPos ? haversine(f.lastPos, p) : 0;
  // GPS が一瞬だけ遠くへ飛ぶことがある。時速 216km（60m/秒）を超える移動は測位の誤りとして距離に数えない。
  if (d / Math.max(dt, 1) > 60) { f.lastPos = { lat: p.lat, lng: p.lng }; f.lastT = p.t; f.runSec += dt; return f; }
  // 端末が出す速度（GPS のドップラー速度）が最も確か。無いときや測位の間隔が空いたときは 距離 ÷ 時間。
  // 速度が取れない端末では、8m 未満の動きは GPS のブレとして停車扱いにする。
  const hasSpd = Number.isFinite(p.spd) && p.spd >= 0 && dt <= 5;
  const spd = hasSpd ? p.spd : (d < 8 ? 0 : d / Math.max(dt, 1));
  const x = nightX(f, p.t, c);
  if (spd * 3.6 > c.slowKmh) { f.eff += d * x; f.dist += d; f.runSec += dt; }
  else { addSlow(f, dt, c, x); if (spd > 1 && d < dt * 4) f.dist += d; }
  f.lastPos = { lat: p.lat, lng: p.lng }; f.lastT = p.t;
  return f;
}
// 1 秒ごとの時計：測位が 3 秒以上来ていなければ停車中とみなして時間で加算する。
// 15 秒を超える空白（画面を消していた等）はここでは足さず、次の測位で平均速度から判断する。
export function fareTick(f, now, c = FARE) {
  if (!f.started || f.lastT == null) return f;
  const dt = (now - f.lastT) / 1000;
  if (dt >= 3 && dt <= 15) { addSlow(f, dt, c, nightX(f, now, c)); f.lastT = now; }
  return f;
}
// 運賃：初乗り距離までは初乗り運賃。超えたら 加算距離「まで」ごとに加算額（超えた時点で 1 回目が加算される）。
export function fareMeter(f, c = FARE) {
  if (!f.started) return 0;
  const over = f.eff - c.baseDist - 0.01;   // 計算誤差でちょうど境目のときに 1 回多く数えないよう 1cm の余裕を持たせる
  return c.base + (over > 0 ? Math.ceil(over / c.unitDist) * c.unit : 0);
}
export const fareTotal = (f, c = FARE) => fareMeter(f, c) + (f.pickup ? c.pickup : 0);
// 次の加算までの残り（m 換算）
export const fareToNext = (f, c = FARE) => f.eff <= c.baseDist ? c.baseDist - f.eff : c.unitDist - ((f.eff - c.baseDist) % c.unitDist);
export const yen = n => '¥' + Math.round(n).toLocaleString('ja-JP');

// ---- 営業日報と営業分析 ----
const p2 = n => String(n).padStart(2, '0');
// 営業日：日付をまたぐ勤務を 1 日にまとめられるよう、区切りの時刻（startHour）より前は前日ぶんに数える。
export function dayKey(t, startHour = 0) {
  const d = new Date(t - startHour * 3600000);
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
}
export const dayLabel = key => { const [y, m, d] = key.split('-').map(Number); return `${m}月${d}日（${DOW[new Date(y, m - 1, d).getDay()][0]}）`; };
export function shiftDay(key, n) { const [y, m, d] = key.split('-').map(Number); const x = new Date(y, m - 1, d + n); return `${x.getFullYear()}-${p2(x.getMonth() + 1)}-${p2(x.getDate())}`; }
// 乗車区分：迎車を押した乗車＝アプリ配車、押していない乗車＝手上げ
export const rideCategory = t => (t.category === 'app' || t.pickup) ? 'app' : 'street';
export const CATEGORY = { street: { label: '手上げ', color: '#2f5fe0' }, app: { label: 'アプリ', color: '#f08c2e' } };
export function summarize(trips) {
  const s = { count: 0, sales: 0, dist: 0, runSec: 0, street: { count: 0, sales: 0 }, app: { count: 0, sales: 0 } };
  for (const t of trips) {
    const c = s[rideCategory(t)], fare = t.fare || 0;
    s.count++; s.sales += fare; c.count++; c.sales += fare;
    s.dist += t.meterDist ?? t.dist ?? 0; s.runSec += t.runSec ?? (t.end && t.start ? (t.end.t - t.start.t) / 1000 : 0);
  }
  return s;
}
// 期間（営業日 from〜to）、曜日、時間帯（乗車時刻の時）、乗車区分で絞り込む。指定のない条件は無視する。
export function filterTrips(trips, { from, to, dow, band, category, startHour = 0 } = {}) {
  return trips.filter(t => {
    if (!t.start || !t.end) return false;
    const key = dayKey(t.start.t, startHour), d = new Date(t.start.t);
    if (from && key < from) return false;
    if (to && key > to) return false;
    if (dow != null && dow !== '' && d.getDay() !== +dow) return false;
    if (band) { const b = BANDS.find(x => x.key === band); if (b && !(d.getHours() >= b.from && d.getHours() < b.to)) return false; }
    if (category && rideCategory(t) !== category) return false;
    return true;
  });
}
// 乗車地点のヒートマップ用：約 200m のマス目ごとに件数と売上をまとめ、最多のマスを 100 とした濃さを付ける。
export function heatCells(trips, cell = 0.002) {
  const m = new Map();
  for (const t of trips) {
    const k = `${Math.round(t.start.lat / cell)}:${Math.round(t.start.lng / cell)}`;
    const c = m.get(k) || { lat: 0, lng: 0, n: 0, sales: 0 };
    c.lat += t.start.lat; c.lng += t.start.lng; c.n++; c.sales += t.fare || 0; m.set(k, c);
  }
  const list = [...m.values()].map(c => ({ ...c, lat: c.lat / c.n, lng: c.lng / c.n }));
  const top = list.reduce((x, c) => Math.max(x, c.n), 1);
  return list.map(c => ({ ...c, pct: Math.round(c.n / top * 100) })).sort((a, b) => b.n - a.n);
}
// 時間帯別・曜日別の売上（どの時間帯・曜日で売上を上げやすいかを見る）
export function salesBy(trips) {
  const hour = Array.from({ length: 24 }, () => ({ count: 0, sales: 0 })), dow = Array.from({ length: 7 }, () => ({ count: 0, sales: 0 }));
  for (const t of trips) { const d = new Date(t.start.t); for (const x of [hour[d.getHours()], dow[d.getDay()]]) { x.count++; x.sales += t.fare || 0; } }
  return { hour, dow };
}
export const PAY_METHODS = ['現金', 'カード', '電子マネー・QR', 'チケット', 'アプリ決済'];
// 迎車料金と運賃の内訳。金額を手で直した乗車は、直した合計から迎車料金を引いたものを運賃とする。
export function fareParts(t) {
  const total = t.fare ?? 0, est = t.fareEst ?? total, pickup = t.pickup ? Math.max(0, est - (t.fareMeter ?? est)) : 0;
  return { total, pickup: Math.min(pickup, total), meter: total - Math.min(pickup, total), edited: t.fareEst != null && t.fareEst !== total };
}
// 手取りの見込み（目安）。売上を税抜きにし、アプリ配車の手数料を引いて、歩合率を掛ける。会社ごとの細かい決まりは反映しない。
export function takeHome(trips, p = {}) { // p = { rate: 歩合率 %, taxEx: 税抜きで計算するか, appFee: アプリ配車の手数料 % }
  const rate = Math.min(100, +p.rate); if (!(rate > 0)) return null;
  let sales = 0, fee = 0;
  for (const t of trips) { const f = t.fare || 0; sales += f; if (rideCategory(t) === 'app') fee += f * Math.min(100, Math.max(0, +p.appFee || 0)) / 100; }
  const base = (p.taxEx === false ? sales : sales / 1.1) - fee;
  return { sales, fee: Math.round(fee), base: Math.round(base), pay: Math.max(0, Math.round(base * rate / 100)), rate };
}
// 業務記録の記載事項。旅客自動車運送事業運輸規則 第25条（一般乗用＝タクシーは第3項）が、記録するよう定めている項目。
// 書式（様式）は法令では決まっておらず、項目がそろっていればよい。記録は 1 年間保存する。
export const odoDist = shift => { const a = shift?.start?.odo, b = shift?.end?.odo; return a !== '' && b !== '' && a != null && b != null && +b >= +a ? +b - +a : null; };
export function reportMissing(meta = {}, shift = {}) { // まだ入っていない項目の名前を返す
  const m = [], has = v => v !== '' && v != null;
  if (!has(meta.driver)) m.push('運転者の氏名');
  if (!has(meta.car)) m.push('車両の登録番号');
  for (const [k, name] of [['start', '業務開始'], ['end', '業務終了']]) {
    const e = shift[k] || {};
    if (!has(e.t)) m.push(`${name}の日時`); if (!has(e.address)) m.push(`${name}の地点`); if (!has(e.odo)) m.push(`${name}時の走行距離計`);
  }
  if ((shift.breaks || []).some(b => !has(b.e) || !has(b.address))) m.push('休憩・仮眠の終了時刻または地点');
  return m;
}
// 営業日報（業務記録）の CSV。meta と shift を渡すと、法令の記載事項を先頭に付ける。
export function reportCsv(trips, startHour = 0, meta = null, shift = null, day = '') {
  const q = v => /[",\n]/.test(String(v ?? '')) ? `"${String(v).replace(/"/g, '""')}"` : String(v ?? '');
  const tm = t => { if (t == null || t === '') return ''; const d = new Date(t); return `${p2(d.getHours())}:${p2(d.getMinutes())}`; };
  const dt = t => t == null || t === '' ? '' : `${dayKey(t, 0)} ${tm(t)}`;
  const rows = trips.map((t, i) => { const f = fareParts(t); return [i + 1, dayKey(t.start.t, startHour), tm(t.start.t), tm(t.end.t), t.start.address, t.end.address, ((t.meterDist ?? t.dist ?? 0) / 1000).toFixed(2), f.meter, f.pickup, f.total, CATEGORY[rideCategory(t)].label, t.payMethod || '']; });
  const sum = trips.reduce((a, t) => a + (t.fare || 0), 0), km = trips.reduce((a, t) => a + (t.meterDist ?? t.dist ?? 0), 0) / 1000;
  const body = [['回', '営業日', '乗車時刻', '降車時刻', '乗車場所', '降車場所', '実車距離km', '運賃', '迎車料金', '合計', '乗車区分', '決済方法'], ...rows, ['合計', '', '', '', '', '', km.toFixed(2), '', '', sum, `${trips.length}回`, '']];
  if (!meta && !shift) return body.map(r => r.map(q).join(',')).join('\n');
  const s = shift || {}, m = meta || {}, od = odoDist(s);
  const head = [['業務記録（乗務日報）'], ['営業日', day || (trips[0] ? dayKey(trips[0].start.t, startHour) : '')], ['事業者名', m.company || ''], ['運転者の氏名', m.driver || ''], ['車両の登録番号', m.car || ''],
    ['', '日時', '地点', '走行距離計km'], ['業務開始', dt(s.start?.t), s.start?.address || '', s.start?.odo ?? ''], ['業務終了', dt(s.end?.t), s.end?.address || '', s.end?.odo ?? ''],
    ['業務に従事した距離km', od ?? ''], ['主な経過地点', '旅客が乗車した区間（下の表）のとおり'],
    ...((s.breaks || []).length ? s.breaks.map((b, i) => [`休憩・仮眠${i + 1}`, `${dt(b.s)}〜${tm(b.e)}`, b.address || '']) : [['休憩・仮眠', 'なし']]),
    ['業務の交替', s.swap || 'なし'], ['睡眠施設の利用', s.sleep || 'なし'], ['事故・著しい遅延などの異常（概要と原因）', s.incident || 'なし'], [], ['旅客が乗車した区間']];
  return [...head, ...body].map(r => r.map(q).join(',')).join('\n');
}
