// 支払い方法の変更と解約：Stripe の管理画面（カスタマーポータル）の URL を作って返す。
const B = require('../lib/billing');
exports.handler = B.handler(async event => {
  const user = await B.userFromEvent(event), cur = await B.getSub(user.id);
  if (!cur?.stripe_customer_id) throw B.fail(400, '有料版の契約が見つかりません');
  const s = await B.stripe('POST', 'billing_portal/sessions', { customer: cur.stripe_customer_id, return_url: `${B.siteUrl()}/`, ...(process.env.STRIPE_PORTAL_CONFIG ? { configuration: process.env.STRIPE_PORTAL_CONFIG } : {}) } // 同じ Stripe アカウントのほかの商品の画面が出ないよう、このアプリ用の設定を指定する);
  return B.json(200, { url: s.url });
});
