// Stripe からの通知を受けて、契約の状態をデータベースに書く。
// 申し込みの完了、更新、支払いの失敗、解約のたびに Stripe がここを呼ぶ。署名を確かめてから処理する。
const B = require('../lib/billing');
exports.handler = B.handler(async event => {
  const raw = event.isBase64Encoded ? Buffer.from(event.body || '', 'base64').toString('utf8') : event.body || '';
  if (!B.verifySignature(raw, event.headers['stripe-signature'] || event.headers['Stripe-Signature'], B.env('STRIPE_WEBHOOK_SECRET'))) throw B.fail(400, '署名を確認できません');
  const ev = JSON.parse(raw), o = ev.data?.object || {};
  // 同じ Stripe のアカウントでほかの商品も売っている場合に備えて、このアプリの月額プランの契約だけを扱う
  const ours = sub => (sub.items?.data || []).some(i => (i.price?.id || i.price) === B.env('STRIPE_PRICE_ID'));
  if (ev.type === 'checkout.session.completed' && o.mode === 'subscription' && o.client_reference_id && o.subscription) {
    const sub = await B.stripe('GET', `subscriptions/${encodeURIComponent(typeof o.subscription === 'string' ? o.subscription : o.subscription.id)}`);
    if (ours(sub)) await B.upsertSub(B.rowFromSubscription(sub, o.client_reference_id));
  } else if (['customer.subscription.created', 'customer.subscription.updated', 'customer.subscription.deleted'].includes(ev.type) && ours(o)) {
    const uid = o.metadata?.user_id;
    if (uid) await B.upsertSub(B.rowFromSubscription(o, uid)); else await B.patchSubBySubscription(o.id, B.rowFromSubscription(o));
  }
  return B.json(200, { received: true });
});
