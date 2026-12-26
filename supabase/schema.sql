-- タクシーシミュレーター（有料版）のデータベース設定
-- Supabase の「SQL Editor」に全部貼り付けて「Run」を 1 回押す。何度実行しても同じ結果になる。

-- 1) 乗車記録：本人だけが読み書きできる
create table if not exists public.trips (
  user_id    uuid        not null default auth.uid() references auth.users on delete cascade,
  id         text        not null,                 -- 端末で付けた乗車 ID
  started_at timestamptz not null,                 -- 乗車時刻（日報の絞り込み用）
  data       jsonb       not null,                 -- 乗車 1 件の中身（乗降地点、ルート、料金、区分）
  deleted    boolean     not null default false,   -- 端末で削除した記録（ほかの端末にも削除を伝えるため行は残す）
  updated_at timestamptz not null default now(),
  primary key (user_id, id)
);
alter table public.trips enable row level security;
drop policy if exists "trips_own" on public.trips;
create policy "trips_own" on public.trips for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- 更新時刻はサーバーの時計で付ける（端末の時計がずれていても、ほかの端末が更新を取りこぼさないように）
create or replace function public.touch_updated_at() returns trigger
language plpgsql set search_path = '' as $$ begin new.updated_at = now(); return new; end $$;
drop trigger if exists trips_touch on public.trips;
create trigger trips_touch before insert or update on public.trips for each row execute function public.touch_updated_at();
create index if not exists trips_user_updated on public.trips (user_id, updated_at);

-- 1.5) 業務記録（業務開始・終了、休憩など）、お気に入り地点、日報の記載事項：本人だけが読み書きできる
create table if not exists public.userdata (
  user_id    uuid        not null default auth.uid() references auth.users on delete cascade,
  key        text        not null,                 -- 'shift:2026-12-21'、'favs'、'report' など
  value      jsonb,
  updated_at timestamptz not null default now(),
  primary key (user_id, key)
);
alter table public.userdata enable row level security;
drop policy if exists "userdata_own" on public.userdata;
create policy "userdata_own" on public.userdata for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
drop trigger if exists userdata_touch on public.userdata;
create trigger userdata_touch before insert or update on public.userdata for each row execute function public.touch_updated_at();

-- 2) 位置情報の共有：書けるのは本人だけ。見るのは下の関数からだけ
create table if not exists public.shares (
  token      text        primary key,              -- 共有リンクに入る、推測できない長い文字列
  user_id    uuid        not null default auth.uid() references auth.users on delete cascade,
  lat        double precision,
  lng        double precision,
  heading    real,
  status     text,                                 -- 空車・実車・迎車・支払
  updated_at timestamptz not null default now(),
  expires_at timestamptz not null                  -- この時刻を過ぎると見られなくなる
);
alter table public.shares enable row level security;
drop policy if exists "shares_own" on public.shares;
create policy "shares_own" on public.shares for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

drop trigger if exists shares_touch on public.shares;
create trigger shares_touch before insert or update on public.shares for each row execute function public.touch_updated_at();

-- 共有リンクを開いた人（ログインしていない人）は、この関数でだけ位置を見られる。
-- リンクの文字列を知っていて、期限内のものに限る。一覧を取ることはできない。
create or replace function public.get_share(p_token text)
returns table (lat double precision, lng double precision, heading real, status text, updated_at timestamptz, expires_at timestamptz)
language sql stable security definer set search_path = public as $$
  select s.lat, s.lng, s.heading, s.status, s.updated_at, s.expires_at
  from public.shares s
  where s.token = p_token and s.expires_at > now() and length(p_token) >= 20
$$;
revoke all on function public.get_share(text) from public;
grant execute on function public.get_share(text) to anon, authenticated;

-- 3) 有料版の契約状態：本人は読むだけ。書くのは、Stripe からの通知を受けたサーバー（管理用の鍵）だけ
create table if not exists public.subscriptions (
  user_id                uuid        primary key references auth.users on delete cascade,
  stripe_customer_id     text,
  stripe_subscription_id text,
  status                 text        not null default 'none',   -- active（有効）、past_due（支払い待ち）、canceled（解約済み）など
  current_period_end     timestamptz,                           -- 今の契約期間の終わり
  cancel_at_period_end   boolean     not null default false,    -- 期間の終わりで解約する予定か
  updated_at             timestamptz not null default now()
);
alter table public.subscriptions enable row level security;
drop policy if exists "subscriptions_read_own" on public.subscriptions;
create policy "subscriptions_read_own" on public.subscriptions for select to authenticated using (user_id = auth.uid());
create index if not exists subscriptions_by_sub on public.subscriptions (stripe_subscription_id);
drop trigger if exists subscriptions_touch on public.subscriptions;
create trigger subscriptions_touch before insert or update on public.subscriptions for each row execute function public.touch_updated_at();

-- ---- 有料版の案内の記録（売れるかどうかを確かめるための数） ----
-- 無料版で有料の機能を押した回数と、「発売されたら使いたい／いまは使わない」の答え。名前・連絡先・位置情報は入れない。
-- 書き込みだけを全員に許し、読むのは管理画面（Table Editor）からだけ。
create table if not exists public.feedback (
  id         bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  device     text not null check (char_length(device) between 8 and 40),   -- 同じ端末を二重に数えないための、でたらめな番号
  kind       text not null check (kind in ('open', 'want', 'no')),         -- open＝案内が出た、want＝使いたい、no＝いまは使わない
  feature    text check (char_length(feature) <= 40),                      -- どこから出たか（search、route、menu）
  choice     text check (char_length(choice) <= 40),                       -- いちばん使いたい機能（nav、report、analysis、sync）
  edition    text check (char_length(edition) <= 10)
);
alter table public.feedback enable row level security;
drop policy if exists "feedback_insert_any" on public.feedback;
create policy "feedback_insert_any" on public.feedback for insert to anon, authenticated with check (true);
grant insert on public.feedback to anon, authenticated;
