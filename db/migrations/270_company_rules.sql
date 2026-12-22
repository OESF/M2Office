-- 会社の決まりづくり（仕様書 第63.13節、ADR-0196、第 0.776.0 版）
--
-- company_rule_drafts: 決まりの下書き。答え・会社が足した文・言い方・できた文書・使った部品と版を持つ。
--   決めた決まりの本文は社内規程（knowledge_items・knowledge_item_versions）に置き、ここには結びつきだけを残す。答えは、次に直すときの元になるので残す。
-- company_rule_notices: 従業員に知らせた記録（日・相手・版）。
-- company_rule_reads: 本人が開いた日（最初の 1 回）。「読みました」は押させない（Q-644）。
--
-- 巻き戻し: 前の版に戻しても動く（足した表は読まれない）。消すなら、この 3 つの表を drop table する。決めた決まりは社内規程に残る。

create table if not exists company_rule_drafts (
  id                text primary key,
  tenant_id         text not null references tenants(id) on delete cascade,
  kind              text not null check (char_length(kind) between 1 and 40),
  status            text not null default 'asking' check (status in ('asking', 'draft', 'decided', 'dropped')),
  answers           jsonb not null default '{}',
  additions         jsonb not null default '[]',
  terms             jsonb not null default '{}',
  docs              jsonb not null default '[]',
  parts             jsonb not null default '[]',
  knowledge_id      text references knowledge_items(id) on delete set null,
  knowledge_version integer,
  effective_from    date,
  created_by        text not null,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  decided_by        text,
  decided_at        timestamptz
);
-- 同じ決まりの作りかけは、会社に 1 つだけ（2 人の管理者が始めても、続きから始まる）
create unique index if not exists company_rule_drafts_open on company_rule_drafts (tenant_id, kind) where status in ('asking', 'draft');
create index if not exists company_rule_drafts_tenant on company_rule_drafts (tenant_id, status, updated_at desc);
alter table company_rule_drafts enable row level security;
drop policy if exists tenant_isolation on company_rule_drafts;
create policy tenant_isolation on company_rule_drafts using (tenant_id = m2o_current_tenant()) with check (tenant_id = m2o_current_tenant());
grant select, insert, update, delete on company_rule_drafts to m2office_app;

create table if not exists company_rule_notices (
  id            text primary key,
  tenant_id     text not null references tenants(id) on delete cascade,
  knowledge_id  text not null references knowledge_items(id) on delete cascade,
  version       integer not null,
  notified_by   text not null,
  notified_at   timestamptz not null default now(),
  user_ids      text[] not null default '{}',
  -- アカウントの無い従業員（人事の台帳の ID）。承認の後にメールで知らせた人
  employee_ids  text[] not null default '{}'
);
create index if not exists company_rule_notices_item on company_rule_notices (tenant_id, knowledge_id, notified_at desc);
alter table company_rule_notices enable row level security;
drop policy if exists tenant_isolation on company_rule_notices;
create policy tenant_isolation on company_rule_notices using (tenant_id = m2o_current_tenant()) with check (tenant_id = m2o_current_tenant());
grant select, insert, update, delete on company_rule_notices to m2office_app;

create table if not exists company_rule_reads (
  tenant_id     text not null references tenants(id) on delete cascade,
  knowledge_id  text not null references knowledge_items(id) on delete cascade,
  version       integer not null,
  user_id       text not null,
  opened_at     timestamptz not null default now(),
  primary key (tenant_id, knowledge_id, version, user_id)
);
alter table company_rule_reads enable row level security;
drop policy if exists tenant_isolation on company_rule_reads;
create policy tenant_isolation on company_rule_reads using (tenant_id = m2o_current_tenant()) with check (tenant_id = m2o_current_tenant());
grant select, insert, update, delete on company_rule_reads to m2office_app;
