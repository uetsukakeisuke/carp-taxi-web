// 有料版の申し込み：Stripe の支払い画面の URL を作って返す。
const B = require('../lib/billing');
exports.handler = B.handler(async event => {
  const user = await B.userFromEvent(event), cur = await B.getSub(user.id);
  if (B.isActive(cur)) return B.json(200, { already: true });
  const s = await B.stripe('POST', 'checkout/sessions', {
    mode: 'subscription', locale: 'ja', client_reference_id: user.id,
    line_items: { 0: { price: B.env('STRIPE_PRICE_ID'), quantity: 1 } },
    ...(cur?.stripe_customer_id ? { customer: cur.stripe_customer_id } : { customer_email: user.email }),
    subscription_data: { metadata: { user_id: user.id } },
    success_url: `${B.siteUrl()}/?paid=1`, cancel_url: `${B.siteUrl()}/?paid=0`,
  });
  return B.json(200, { url: s.url });
});
