// 版の切り替えと、運営側で用意する Google Maps の API キー。
// 無料版と有料版の出し分けは、いまはこのファイルの値で決める（将来はアカウントの契約状態で決める）。
export const EDITION = 'free';   // 'free'＝一般向け（無料版）／'pro'＝タクシードライバー向け（有料版）
export const MAPS_KEY = '';      // 運営側のキーを入れると、利用者は何も入力せずに使える。空欄なら初回に入力画面を出す

// 有料版のサーバー（Supabase）。URL と公開用キー（Publishable key）を入れると、ログイン・記録のサーバー保存・位置共有が使える。
// ここに入れるのは公開してよい鍵だけ（データを守るのはデータベース側の権限設定）。secret / service_role のキーは絶対に入れない。
export const SUPABASE_URL = 'https://fzahmntkyfssamwxfcek.supabase.co';
export const SUPABASE_KEY = 'sb_publishable_O73nNKhhur5mMjNqqglBNQ_NEBEyGu0';

// 課金（Stripe）。true にすると、有料版はログインして月額プランを契約した人だけが使えるようになり、
// 「版の切り替え」と ?edition=pro は使えなくなる。サーバー側の設定（Netlify の環境変数と Stripe の Webhook）が済んでから true にする。
export const BILLING = false;
export const PRICE_LABEL = '月額 700 円（税込）';
