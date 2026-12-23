// 課金のサーバー側の部品のテスト（Stripe や Supabase には実際にはつながない）。実行：node tests/billing.test.cjs
const assert = require('assert'), crypto = require('crypto');
const B = require('../netlify/lib/billing');
(async () => {
  // 署名の確認
  const secret = 'whsec_test', body = JSON.stringify({ id: 'evt_1', type: 'x' }), now = 1800000000000, t = Math.floor(now / 1000);
  const sign = (ts, b, s = secret) => crypto.createHmac('sha256', s).update(`${ts}.${b}`).digest('hex');
  assert.equal(B.verifySignature(body, `t=${t},v1=${sign(t, body)}`, secret, now), true);
  assert.equal(B.verifySignature(body, `t=${t},v1=${'0'.repeat(64)},v1=${sign(t, body)}`, secret, now), true);       // 鍵の切り替え中は署名が 2 つ付く
  assert.equal(B.verifySignature(body + ' ', `t=${t},v1=${sign(t, body)}`, secret, now), false);                     // 中身が 1 文字でも違えば通さない
  assert.equal(B.verifySignature(body, `t=${t},v1=${sign(t, body, 'whsec_other')}`, secret, now), false);            // 別の鍵
  assert.equal(B.verifySignature(body, `t=${t - 301},v1=${sign(t - 301, body)}`, secret, now), false);               // 5 分より古い
  for (const h of ['', undefined, 't=abc,v1=zz', `v1=${sign(t, body)}`, `t=${t}`, `t=${t},v1=short`]) assert.equal(B.verifySignature(body, h, secret, now), false);
  // 定期課金の情報 → 表の 1 行（期間の終わりは API の版によって置き場所が違う）
  assert.deepEqual(B.rowFromSubscription({ id: 'sub_1', customer: 'cus_1', status: 'active', current_period_end: 1800000000, cancel_at_period_end: false }, 'u1'),
    { user_id: 'u1', stripe_customer_id: 'cus_1', stripe_subscription_id: 'sub_1', status: 'active', current_period_end: '2027-01-15T08:00:00.000Z', cancel_at_period_end: false });
  const r2 = B.rowFromSubscription({ id: 'sub_2', customer: { id: 'cus_2' }, status: 'canceled', cancel_at_period_end: true, items: { data: [{ current_period_end: 1800000000 }] } });
  assert.deepEqual(r2, { stripe_customer_id: 'cus_2', stripe_subscription_id: 'sub_2', status: 'canceled', current_period_end: '2027-01-15T08:00:00.000Z', cancel_at_period_end: true });
  assert.deepEqual(['active', 'trialing', 'past_due', 'canceled', 'incomplete', 'none'].map(s => B.isActive({ status: s })), [true, true, true, false, false, false]); assert.equal(B.isActive(null), false);
  assert.deepEqual(B.form({ mode: 'subscription', line_items: { 0: { price: 'price_1', quantity: 1 } }, subscription_data: { metadata: { user_id: 'あ' } }, skip: null }),
    ['mode=subscription', 'line_items%5B0%5D%5Bprice%5D=price_1', 'line_items%5B0%5D%5Bquantity%5D=1', 'subscription_data%5Bmetadata%5D%5Buser_id%5D=%E3%81%82']);

  // 3 つの入口を、模擬の Stripe / Supabase で通しで動かす
  Object.assign(process.env, { STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_PRICE_ID: 'price_700', STRIPE_WEBHOOK_SECRET: secret, SUPABASE_URL: 'https://sb.example', SUPABASE_KEY: 'pub', SUPABASE_SERVICE_KEY: 'svc', URL: 'https://app.example/' });
  const subs = {}, calls = [];
  global.fetch = async (url, o = {}) => {
    calls.push([o.method || 'GET', url, o.body]); const res = (status, j) => ({ ok: status < 300, status, json: async () => j, text: async () => JSON.stringify(j) });
    if (url === 'https://sb.example/auth/v1/user') return o.headers.authorization === 'Bearer good' && o.headers.apikey === 'pub' ? res(200, { id: 'u1', email: 'a@example.com' }) : res(401, {});
    if (url.startsWith('https://sb.example/rest/v1/subscriptions')) {
      assert.equal(o.headers.apikey, 'svc'); assert.equal(o.headers.authorization, 'Bearer svc');
      if (o.method === 'GET') { const id = decodeURIComponent(url.match(/user_id=eq\.([^&]+)/)[1]); return res(200, subs[id] ? [subs[id]] : []); }
      if (o.method === 'POST') { for (const r of JSON.parse(o.body)) subs[r.user_id] = { ...(subs[r.user_id] || {}), ...r }; return res(201, null); }
      if (o.method === 'PATCH') { const id = decodeURIComponent(url.match(/stripe_subscription_id=eq\.([^&]+)/)[1]); for (const r of Object.values(subs)) if (r.stripe_subscription_id === id) Object.assign(r, JSON.parse(o.body)); return res(204, null); }
    }
    if (url === 'https://api.stripe.com/v1/checkout/sessions') { assert.equal(o.headers.authorization, 'Bearer sk_test_x'); return res(200, { url: 'https://checkout.stripe.example/s1' }); }
    if (url === 'https://api.stripe.com/v1/billing_portal/sessions') return res(200, { url: 'https://billing.stripe.example/p1' });
    if (url === 'https://api.stripe.com/v1/subscriptions/sub_9') return res(200, { id: 'sub_9', customer: 'cus_9', status: 'active', current_period_end: 1800000000, cancel_at_period_end: false, items: { data: [{ price: { id: 'price_700' } }] } });
    if (url === 'https://api.stripe.com/v1/subscriptions/sub_other') return res(200, { id: 'sub_other', customer: 'cus_x', status: 'active', current_period_end: 1800000000, items: { data: [{ price: { id: 'price_other_product' } }] } });
    return res(404, { error: { message: 'not mocked ' + url } });
  };
  const call = async (name, ev) => { const r = await require(`../netlify/functions/${name}`).handler({ httpMethod: 'POST', headers: {}, ...ev }); return [r.statusCode, JSON.parse(r.body)]; };
  const realNow = Date.now; const hook = obj => { const b = JSON.stringify(obj), ts = Math.floor(realNow() / 1000); return { body: b, headers: { 'stripe-signature': `t=${ts},v1=${sign(ts, b)}` } }; };

  assert.deepEqual(await call('checkout', {}), [401, { error: 'ログインが必要です' }]);
  assert.equal((await call('checkout', { headers: { authorization: 'Bearer bad' } }))[0], 401);
  assert.equal((await call('checkout', { httpMethod: 'GET', headers: { authorization: 'Bearer good' } }))[0], 405);
  assert.deepEqual(await call('checkout', { headers: { authorization: 'Bearer good' } }), [200, { url: 'https://checkout.stripe.example/s1' }]);
  const sent = decodeURIComponent(calls.find(c => c[1].endsWith('/checkout/sessions'))[2]);
  for (const w of ['mode=subscription', 'client_reference_id=u1', 'line_items[0][price]=price_700', 'customer_email=a@example.com', 'subscription_data[metadata][user_id]=u1', 'success_url=https://app.example/?paid=1', 'cancel_url=https://app.example/?paid=0']) assert.ok(sent.includes(w), w);
  assert.deepEqual(await call('portal', { headers: { authorization: 'Bearer good' } }), [400, { error: '有料版の契約が見つかりません' }]);     // 契約前は管理画面を出さない

  assert.equal((await call('stripe-webhook', { body: '{}', headers: { 'stripe-signature': 't=1,v1=00' } }))[0], 400);                   // 署名のない通知は受け付けない
  assert.deepEqual(subs, {});
  await call('stripe-webhook', hook({ type: 'checkout.session.completed', data: { object: { mode: 'subscription', client_reference_id: 'someone', subscription: 'sub_other', customer: 'cus_x' } } }));
  await call('stripe-webhook', hook({ type: 'customer.subscription.updated', data: { object: { id: 'sub_other', status: 'active', items: { data: [{ price: { id: 'price_other_product' } }] }, metadata: { user_id: 'someone' } } } }));
  assert.deepEqual(subs, {});                                                                                                          // 同じ Stripe アカウントの、ほかの商品の契約は無視する
  assert.deepEqual(await call('stripe-webhook', hook({ type: 'checkout.session.completed', data: { object: { mode: 'subscription', client_reference_id: 'u1', subscription: 'sub_9', customer: 'cus_9' } } })), [200, { received: true }]);
  assert.deepEqual(subs.u1, { user_id: 'u1', stripe_customer_id: 'cus_9', stripe_subscription_id: 'sub_9', status: 'active', current_period_end: '2027-01-15T08:00:00.000Z', cancel_at_period_end: false });
  assert.deepEqual(await call('checkout', { headers: { authorization: 'Bearer good' } }), [200, { already: true }]);                    // 契約中は二重に申し込めない
  process.env.STRIPE_PORTAL_CONFIG = 'bpc_taxi';
  assert.deepEqual(await call('portal', { headers: { authorization: 'Bearer good' } }), [200, { url: 'https://billing.stripe.example/p1' }]);
  assert.ok(decodeURIComponent(calls.filter(c => c[1].endsWith('/billing_portal/sessions')).pop()[2]).includes('configuration=bpc_taxi'));                 // このアプリ用の解約画面を指定する
  await call('stripe-webhook', hook({ type: 'customer.subscription.updated', data: { object: { id: 'sub_9', customer: 'cus_9', status: 'active', cancel_at_period_end: true, items: { data: [{ current_period_end: 1800000000, price: { id: 'price_700' } }] }, metadata: { user_id: 'u1' } } } }));
  assert.equal(subs.u1.cancel_at_period_end, true); assert.equal(subs.u1.status, 'active');                                             // 解約の予約：期間の終わりまでは有効
  await call('stripe-webhook', hook({ type: 'customer.subscription.deleted', data: { object: { id: 'sub_9', customer: 'cus_9', status: 'canceled', cancel_at_period_end: false, items: { data: [{ price: 'price_700' }] }, metadata: {} } } }));
  assert.equal(subs.u1.status, 'canceled'); assert.equal(subs.u1.user_id, 'u1');                                                        // 利用者の ID が付いていない通知は、契約の ID で探して更新する
  await call('stripe-webhook', hook({ type: 'invoice.paid', data: { object: {} } })); assert.equal(subs.u1.status, 'canceled');         // 関係のない通知は何もしない
  delete process.env.STRIPE_PRICE_ID; subs.u1.status = 'canceled';
  assert.deepEqual(await call('checkout', { headers: { authorization: 'Bearer good' } }), [500, { error: '環境変数 STRIPE_PRICE_ID が設定されていません' }]);
  console.log('billing: server tests passed');
})().catch(e => { console.error(e); process.exit(1); });
