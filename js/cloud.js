// 有料版のサーバー連携（Supabase）：ログイン、乗車記録のサーバー保存、位置情報の共有。
// データを守っているのはデータベース側の権限設定（supabase/schema.sql）で、ここに入る鍵は公開してよいもの。
let sb = null, ready = null;
const loadScript = src => new Promise((res, rej) => {
  if (window.supabase?.createClient) return res();
  const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('サーバー連携の部品を読み込めませんでした')); document.head.append(s);
});
export function init(url, key) {
  return ready ||= loadScript('vendor/supabase.js').then(() => {
    sb = window.supabase.createClient(url, key, { auth: { storageKey: 'taxisim.auth', persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } });
  });
}
const JP = [ // よく出るエラーを日本語にする
  [/invalid login credentials/i, 'メールアドレスかパスワードが違います'],
  [/already registered|already been registered/i, 'このメールアドレスは登録済みです。ログインしてください'],
  [/email not confirmed/i, '確認メールのリンクを開いてから、ログインしてください'],
  [/rate limit|too many|security purposes/i, '短い時間に何度も操作されました。少し待ってからもう一度お試しください'],
  [/password should be|weak password/i, 'パスワードが短すぎるか、簡単すぎます'],
  [/unable to validate email|invalid.*email/i, 'メールアドレスの形が正しくありません'],
  [/failed to fetch|network|load failed/i, '通信できませんでした。電波の状態を確認してください'],
];
const fail = e => { const m = e?.message || String(e); throw new Error(JP.find(([re]) => re.test(m))?.[1] || m); };
const back = () => location.origin + location.pathname; // 確認メールなどのリンクを開いたあとに戻ってくる場所

// ---- ログイン ----
export async function currentUser() { const { data } = await sb.auth.getSession(); return data.session?.user || null; }
export function onAuth(cb) { sb.auth.onAuthStateChange((ev, session) => setTimeout(() => cb(ev, session?.user || null), 0)); }
export async function signUp(email, password) {
  const { data, error } = await sb.auth.signUp({ email, password, options: { emailRedirectTo: back() } }); if (error) fail(error);
  return { needsConfirm: !data.session }; // 確認メールが必要な設定のときは、まだログイン状態にならない
}
export async function signIn(email, password) { const { error } = await sb.auth.signInWithPassword({ email, password }); if (error) fail(error); }
export async function signOut() { const { error } = await sb.auth.signOut(); if (error) fail(error); }
export async function resetPassword(email) { const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: back() }); if (error) fail(error); }
export async function setPassword(password) { const { error } = await sb.auth.updateUser({ password }); if (error) fail(error); }

// ---- 乗車記録 ----
export async function pushTrips(userId, rows) { // rows: [{ id, started_at, data, deleted }]
  for (let i = 0; i < rows.length; i += 20) {
    const { error } = await sb.from('trips').upsert(rows.slice(i, i + 20).map(r => ({ ...r, user_id: userId })), { onConflict: 'user_id,id' }); if (error) fail(error);
  }
}
export async function pullTrips(since) { // since より後にサーバーで更新された記録を、古い順に全部取る
  const out = [];
  for (let from = 0; ; from += 200) {
    let q = sb.from('trips').select('id,data,deleted,updated_at').order('updated_at', { ascending: true }).order('id', { ascending: true }).range(from, from + 199);
    if (since) q = q.gt('updated_at', since);
    const { data, error } = await q; if (error) fail(error);
    out.push(...data); if (data.length < 200) return out;
  }
}

// ---- 業務記録・お気に入りなど（名前つきの小さなデータ）----
export async function pushKv(userId, rows) { // rows: [{ key, value }]
  const { error } = await sb.from('userdata').upsert(rows.map(r => ({ ...r, user_id: userId })), { onConflict: 'user_id,key' }); if (error) fail(error);
}
export async function pullKv(since) {
  let q = sb.from('userdata').select('key,value,updated_at').order('updated_at', { ascending: true }).limit(1000);
  if (since) q = q.gt('updated_at', since);
  const { data, error } = await q; if (error) fail(error);
  return data;
}

// ---- 有料版の契約 ----
export async function getSub() { // 自分の契約状態。契約したことが無ければ null
  const { data, error } = await sb.from('subscriptions').select('status,current_period_end,cancel_at_period_end').maybeSingle(); if (error) fail(error);
  return data;
}
export async function billing(name) { // サーバー側の処理（申し込み＝checkout、支払いと解約の管理＝portal）を呼ぶ
  const { data } = await sb.auth.getSession(), token = data.session?.access_token; if (!token) fail(new Error('ログインが必要です'));
  let r, j;
  try { r = await fetch(`/.netlify/functions/${name}`, { method: 'POST', headers: { authorization: `Bearer ${token}` } }); j = await r.json(); } catch (e) { fail(new Error('Failed to fetch')); }
  if (!r.ok) throw new Error(j?.error || '手続きを始められませんでした');
  return j;
}

// ---- 位置情報の共有 ----
const newToken = () => [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join(''); // 推測できない 32 文字
export async function startShare(userId, hours, pos) {
  await sb.from('shares').delete().lt('expires_at', new Date().toISOString()); // 期限切れの古い共有を片付ける
  const token = newToken(), exp = Date.now() + hours * 3600e3;
  const { error } = await sb.from('shares').insert({ token, user_id: userId, expires_at: new Date(exp).toISOString(), ...pos }); if (error) fail(error);
  return { token, exp };
}
export async function updateShare(token, pos) { const { error } = await sb.from('shares').update(pos).eq('token', token); if (error) fail(error); }
export async function stopShare(token) { const { error } = await sb.from('shares').delete().eq('token', token); if (error) fail(error); }
export async function getShare(token) { // 共有リンクを開いた人が使う。無効・期限切れなら null
  const { data, error } = await sb.rpc('get_share', { p_token: token }); if (error) fail(error);
  return data?.[0] || null;
}
