// 課金（Stripe）とデータベース（Supabase）をつなぐ、サーバー側の共通部品。
// ここで使う鍵はすべて Netlify の環境変数から読む。ファイルには書かない。
//   STRIPE_SECRET_KEY      Stripe のシークレットキー（テスト用は sk_test_…）
//   STRIPE_PRICE_ID        月額プランの価格 ID（price_…）
//   STRIPE_WEBHOOK_SECRET  Webhook の署名シークレット（whsec_…）
//   STRIPE_PORTAL_CONFIG   解約・カード変更の画面の設定 ID（bpc_…）。同じ Stripe アカウントでほかの商品も売っているときに指定する
//   SUPABASE_SERVICE_KEY   Supabase の secret / service_role キー（契約状態の書き込みに使う。絶対に公開しない）
const crypto = require('crypto');

// 公開してよい値（アプリの js/config.js と同じ）はここに持つ。環境変数に入れると、Netlify が「公開ファイルに鍵が含まれている」と誤って止めてしまうため。
const PUBLIC = { SUPABASE_URL: 'https://fzahmntkyfssamwxfcek.supabase.co', SUPABASE_KEY: 'sb_publishable_O73nNKhhur5mMjNqqglBNQ_NEBEyGu0' };
const env = k => { const v = process.env[k] || PUBLIC[k]; if (!v) throw Object.assign(new Error(`環境変数 ${k} が設定されていません`), { status: 500 }); return v; };
const json = (status, body) => ({ statusCode: status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }, body: JSON.stringify(body) });
const fail = (status, message) => Object.assign(new Error(message), { status });

// ログイン中の利用者を確かめる（アプリから送られてきたアクセストークンを Supabase に問い合わせる）
async function userFromEvent(event) {
  const auth = event.headers.authorization || event.headers.Authorization || '';
  if (!/^Bearer .+/.test(auth)) throw fail(401, 'ログインが必要です');
  const r = await fetch(`${env('SUPABASE_URL')}/auth/v1/user`, { headers: { apikey: env('SUPABASE_KEY'), authorization: auth } });
  if (!r.ok) throw fail(401, 'ログインの有効期限が切れています。ログインし直してください');
  const u = await r.json(); if (!u?.id) throw fail(401, 'ログインが必要です');
  return { id: u.id, email: u.email };
}

// Stripe の API を呼ぶ（入れ子の項目は line_items[0][price] の形に展開して送る）
function form(obj, prefix, out = []) {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}[${k}]` : k;
    if (v == null) continue;
    if (typeof v === 'object') form(v, key, out); else out.push(`${encodeURIComponent(key)}=${encodeURIComponent(v)}`);
  }
  return out;
}
async function stripe(method, path, params) {
  const r = await fetch('https://api.stripe.com/v1/' + path, { method, headers: { authorization: `Bearer ${env('STRIPE_SECRET_KEY')}`, 'content-type': 'application/x-www-form-urlencoded' }, body: params ? form(params).join('&') : undefined });
  const j = await r.json();
  if (!r.ok) throw fail(502, `決済サービスでエラーが起きました：${j?.error?.message || r.status}`);
  return j;
}

// Supabase の subscriptions の表を、管理用の鍵で読み書きする
async function db(method, query, body, prefer) {
  const key = env('SUPABASE_SERVICE_KEY');
  const r = await fetch(`${env('SUPABASE_URL')}/rest/v1/subscriptions${query}`, { method, headers: { apikey: key, authorization: `Bearer ${key}`, 'content-type': 'application/json', ...(prefer ? { prefer } : {}) }, body: body ? JSON.stringify(body) : undefined });
  if (!r.ok) throw fail(502, `データベースでエラーが起きました：${r.status} ${(await r.text()).slice(0, 200)}`);
  return method === 'GET' ? r.json() : null;
}
const getSub = async userId => (await db('GET', `?user_id=eq.${encodeURIComponent(userId)}&select=*`))[0] || null;
const upsertSub = row => db('POST', '?on_conflict=user_id', [row], 'resolution=merge-duplicates,return=minimal');
const patchSubBySubscription = (subId, row) => db('PATCH', `?stripe_subscription_id=eq.${encodeURIComponent(subId)}`, row, 'return=minimal');

// Webhook の署名を確かめる（Stripe-Signature: t=時刻,v1=署名）。5 分より古いものは受け付けない。
function verifySignature(raw, header, secret, now = Date.now()) {
  const parts = Object.fromEntries(String(header || '').split(',').map(s => s.trim().split('=')).filter(p => p.length === 2 && p[0] !== 'v1'));
  const sigs = String(header || '').split(',').map(s => s.trim()).filter(s => s.startsWith('v1=')).map(s => s.slice(3));
  const t = +parts.t; if (!t || !sigs.length) return false;
  if (Math.abs(now / 1000 - t) > 300) return false;
  const want = crypto.createHmac('sha256', secret).update(`${t}.${raw}`, 'utf8').digest();
  return sigs.some(s => { try { const got = Buffer.from(s, 'hex'); return got.length === want.length && crypto.timingSafeEqual(got, want); } catch { return false; } });
}
// Stripe の定期課金の情報を、subscriptions の表の 1 行に直す
function rowFromSubscription(sub, userId) {
  const end = sub.current_period_end ?? sub.items?.data?.[0]?.current_period_end ?? null; // API の版によって置き場所が違う
  return { ...(userId ? { user_id: userId } : {}), stripe_customer_id: typeof sub.customer === 'string' ? sub.customer : sub.customer?.id ?? null, stripe_subscription_id: sub.id,
    status: sub.status, current_period_end: end ? new Date(end * 1000).toISOString() : null, cancel_at_period_end: !!sub.cancel_at_period_end };
}
const isActive = row => !!row && ['active', 'trialing', 'past_due'].includes(row.status);

// 関数の共通の枠：POST だけ受け付け、エラーは日本語のメッセージで返す
const handler = fn => async event => {
  try { if (event.httpMethod !== 'POST') return json(405, { error: 'POST で呼び出してください' }); return await fn(event); }
  catch (e) { console.error(e); return json(e.status || 500, { error: e.status ? e.message : 'サーバーでエラーが起きました' }); }
};
const siteUrl = () => (process.env.URL || process.env.DEPLOY_PRIME_URL || '').replace(/\/$/, '');

module.exports = { env, json, fail, userFromEvent, form, stripe, getSub, upsertSub, patchSubBySubscription, verifySignature, rowFromSubscription, isActive, handler, siteUrl };
