-- 制度の変更を会社に知らせる（仕様書 第59.6節・第59.12.7節・第59.12.12節、ADR-0201、第 0.793.0 版）
--
-- ① 会社に知らせる文（ops.law_bulletins）。AI の下書きと、運営者が知らせたもの。どの会社にも同じ文で、会社のデータを含まない
-- ② 会社の側が、知らせた文だけを読む関数（m2o_law_bulletins）。書くことはできない
-- ③ 会社ごとの、届けた記録（law_notices）。運営の側からは読めない（どの会社に届いたかを運営に見せないため）
--
-- 巻き戻し: 表と関数を足すだけなので、前の版に戻しても動く（会社に知らせなくなるだけ）。消すなら、
--   drop function m2o_law_bulletins(); drop table ops.law_bulletins; drop table law_notices;

create table if not exists ops.law_bulletins (
  id            text primary key,
  -- もとになった変更（ops.law_changes）。変更は消さないが、消しても文は残す
  change_id     text not null,
  state         text not null default 'draft' check (state in ('draft', 'sent', 'dismissed', 'withdrawn')),
  title         text not null check (char_length(title) between 1 and 200),
  what          text not null check (char_length(what) between 1 and 2000),
  todo          text not null default '' check (char_length(todo) <= 2000),
  from_on       date,
  to_on         date,
  boundary_on   date,
  areas         text[] not null default '{}',
  facts         text[] not null default '{}',
  -- 「M2Office では」。知らせるときにプログラムが書く
  ours          text not null default '',
  source_title  text not null,
  source_url    text not null check (source_url like 'https://%'),
  quote         text not null default '',
  checked_on    date not null,
  -- 直した文を確かめ直すための、元の文
  material      text not null default '',
  unverified    text[] not null default '{}',
  drafted_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  sent_by       text not null default '',
  sent_at       timestamptz,
  closed_by     text not null default '',
  closed_at     timestamptz,
  note          text not null default '',
  check (state not in ('sent', 'withdrawn') or sent_at is not null)
);
-- 1 つの変更から、案か知らせたものは 1 つだけ（取り下げたら作り直せる）
create unique index if not exists law_bulletins_live_idx on ops.law_bulletins (change_id) where state in ('draft', 'sent');
grant select, insert, update, delete on ops.law_bulletins to m2office_ops;

-- 会社の側が読む口。知らせたものと、知らせたあとに取り下げたものだけを返す（400 日分）
create or replace function m2o_law_bulletins()
  returns table (id text, title text, what text, todo text, from_on text, to_on text, boundary_on text, areas text[], facts text[], ours text,
                 source_title text, source_url text, quote text, checked_on text, sent_at timestamptz, withdrawn text)
  language sql stable security definer set search_path = pg_catalog, ops as $$
  select id, title, what, todo, from_on::text, to_on::text, boundary_on::text, areas, facts, ours, source_title, source_url, quote, checked_on::text, sent_at,
         case when state = 'withdrawn' then note end
    from ops.law_bulletins where state in ('sent', 'withdrawn') and sent_at > now() - interval '400 days' order by sent_at, id;
$$;
revoke all on function m2o_law_bulletins() from public;
grant execute on function m2o_law_bulletins() to m2office_app, m2office_ops;

-- 会社ごとの、届けた記録
create table if not exists law_notices (
  tenant_id     text not null references tenants(id) on delete cascade,
  bulletin_id   text not null check (char_length(bulletin_id) between 1 and 100),
  told_at       timestamptz not null default now(),
  -- 45 日前に、もう 1 度知らせた日時
  reminded_at   timestamptz,
  -- 取り下げを知らせた日時
  corrected_at  timestamptz,
  primary key (tenant_id, bulletin_id)
);
alter table law_notices enable row level security;
drop policy if exists tenant_isolation on law_notices;
create policy tenant_isolation on law_notices using (tenant_id = m2o_current_tenant()) with check (tenant_id = m2o_current_tenant());
grant select, insert, update, delete on law_notices to m2office_app;
