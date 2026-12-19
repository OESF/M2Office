-- 制度の見張り（仕様書 第59章、ADR-0178、第 0.733.0 版）。運営の表だけで持ち、会社のデータには触れない。
-- 見る先の住所はプログラムに持ち（packages/core/src/law-watch/sources.ts）、ここには見た結果だけを残す。
-- 巻き戻し: 3 つの表を消し、m2o_ai_platform_total を移行 171 の形に戻す（前の版は表を読まないので、残しても動く）。

create table if not exists ops.law_sources (
  id          text primary key,
  last_run_at timestamptz,
  last_ok_at  timestamptz,
  fails       integer not null default 0,
  error       text not null default '',
  -- 前に見た行の印（文の指紋）。新しい行だけを読み分けるため
  seen        jsonb not null default '[]'::jsonb,
  -- 読み分けられなかった新しい行（AI が使えなかったとき）。次の回にもう一度読む
  pending     jsonb not null default '[]'::jsonb,
  note        text not null default ''
);

create table if not exists ops.law_changes (
  id           text primary key,
  dedupe_key   text not null unique,
  source_id    text not null,
  kind         text not null check (kind in ('numbers', 'build', 'notice', 'law', 'unread')),
  title        text not null,
  what         text not null default '',
  quote        text not null default '',
  url          text not null,
  published_on date,
  stage        text check (stage in ('plan', 'passed', 'promulgated', 'effective')),
  from_on      date,
  to_on        date,
  boundary     text not null default '',
  audience     text not null default '',
  areas        text[] not null default '{}',
  -- 消費税の税率の表に入れる行の案
  tax_rows     jsonb not null default '[]'::jsonb,
  -- 元の文で確かめられなかった項目
  unverified   text[] not null default '{}',
  -- 同じ変更を伝えるほかのページ
  also         jsonb not null default '[]'::jsonb,
  status       text not null default 'open' check (status in ('open', 'done', 'ignored')),
  status_note  text not null default '',
  handled_by   text not null default '',
  handled_at   timestamptz,
  notified_at  timestamptz,
  created_at   timestamptz not null default now()
);
create index if not exists law_changes_open_idx on ops.law_changes (created_at desc) where status = 'open';

create table if not exists ops.law_runs (
  id          text primary key,
  trigger     text not null check (trigger in ('schedule', 'manual')),
  started_by  text not null default '',
  started_at  timestamptz not null default now(),
  finished_at timestamptz,
  read_count  integer not null default 0,
  failed      integer not null default 0,
  found       integer not null default 0,
  -- AI が「制度の変化ではない」とした見出し（運営者が見落としを確かめられるように残す）
  skipped     jsonb not null default '[]'::jsonb,
  tokens      integer not null default 0,
  cost_jpy    numeric(12, 4) not null default 0
);
create index if not exists law_runs_started_idx on ops.law_runs (started_at desc);

grant select, insert, update, delete on ops.law_sources, ops.law_changes, ops.law_runs to m2office_ops;

-- 運営の鍵での今月の合計に、見張りの分を足す（運営の鍵の全体の上限を、見張りも守るため。第23.8.14節）
create or replace function m2o_ai_platform_total(p_since timestamptz)
  returns numeric
  language sql stable security definer set search_path = pg_catalog, public as $$
  select (select coalesce(sum(cost_jpy), 0) from ai_usage where platform_key and not local and at >= p_since)
       + (select coalesce(sum(cost_jpy), 0) from ops.law_runs where started_at >= p_since);
$$;
