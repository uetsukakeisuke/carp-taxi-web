// 支払い方法の変更と解約：Stripe の管理画面（カスタマーポータル）の URL を作って返す。
const B = require('../lib/billing');
exports.handler = B.handler(async event => {
  const user = await B.userFromEvent(event), cur = await B.getSub(user.id);
  if (!cur?.stripe_customer_id) throw B.fail(400, '有料版の契約が見つかりません');
  const s = await B.stripe('POST', 'billing_portal/sessions', { customer: cur.stripe_customer_id, return_url: `${B.siteUrl()}/` });
  return B.json(200, { url: s.url });
});
