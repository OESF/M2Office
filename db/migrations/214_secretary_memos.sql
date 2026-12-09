-- 秘書のメモと催促（仕様書 第10.17節、ADR-0155、Q-399〜Q-401）
--
-- 秘書に話すか打つだけで残せる、本人だけのメモ。秘書が本文・種類（やること・覚え書き）・知らせる時刻・期限を読み取り、
-- 知らせる時刻に知らせ、期限の前に 1 度と期限に「終わりましたか」と催促する。声で残したものは文字だけを持ち、録音は持たない（第10.5.3節）。
-- 見られるのは本人だけ。会社の境界は行単位の制限でも効かせ、本人の境界は処理の側で必ず本人の ID で絞る。
-- 済んだ・やめたメモは 90 日残して消す（Q-400）。
--
-- 巻き戻し: 前の版に戻しても動く（足した表は読まれない）。消すなら drop table secretary_memos;

create table if not exists secretary_memos (
  id            text primary key,
  tenant_id     text not null references tenants(id) on delete cascade,
  user_id       text not null,
  body          text not null check (char_length(body) between 1 and 500),
  kind          text not null check (kind in ('todo', 'note')),
  remind_at     timestamptz,
  due_at        timestamptz,
  nudge_at      timestamptz,
  state         text not null default 'open' check (state in ('open', 'done', 'cancelled')),
  source        text not null check (source in ('secretary', 'chat', 'mobile', 'capture')),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  closed_at     timestamptz,
  reminded_at   timestamptz,
  nudged_at     timestamptz,
  due_asked_at  timestamptz
);
create index if not exists secretary_memos_user_idx on secretary_memos (tenant_id, user_id, state, created_at desc);
-- 見回り（1 分ごと）で、知らせる時刻・期限の前・期限が来たものを探す
create index if not exists secretary_memos_open_idx on secretary_memos (tenant_id) where state = 'open';

alter table secretary_memos enable row level security;
drop policy if exists tenant_isolation on secretary_memos;
create policy tenant_isolation on secretary_memos using (tenant_id = m2o_current_tenant()) with check (tenant_id = m2o_current_tenant());
grant select, insert, update, delete on secretary_memos to m2office_app;
