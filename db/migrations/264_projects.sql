-- プロジェクト管理（内蔵の拡張。仕様書 第62章、第 0.766.0 版で確定、Q-617〜Q-625、ADR-0195）。段 1。
--
-- tenant_settings.projects: 会社の設定（入り切り）。
-- projects: プロジェクト 1 件。ゴール（目的・終わりの姿・期日・大事にすること）と責任者・状態・見られる人を持つ。
-- project_members: メンバー（責任者とメンバー）。見られる人が「メンバーだけ」のとき、ここにいる人だけが見る。
-- project_tasks: 作業と節目。担当は 1 人。日付を人が決めたかを持ち、人が決めた日付はプログラムがずらさない。
--   told_at は担当に知らせた時刻（新しい担当には翌朝のまとめで知らせる）。
--   何割できたかの数字・工数は持たない（第62.6節・第62.15節）。
-- project_links: つながり（前の作業が終わってから、後ろの作業を始める）。
-- project_events: 記録（報告・やり取り・変更・聞き取り・会議・遅れ・計画）。元と元の ID で、同じ記録を 2 度付けない。
-- project_alerts: 遅れ（作業ごと・種類ごとに、解けるまで 1 つ）。担当に聞いた時刻と、責任者に知らせた時刻を持つ。
-- project_asks: 聞き取りと知らせを 1 人 1 日 1 回にまとめるための、送った日（第62.6節・第62.7節）。
--
-- 巻き戻し: 前の版に戻しても動く（足した表と列は読まれない）。
--   消すなら drop table project_asks, project_alerts, project_events, project_links, project_tasks, project_members, projects;
--   alter table tenant_settings drop column projects;

alter table tenant_settings add column if not exists projects jsonb;

create table if not exists projects (
  id            text primary key,
  tenant_id     text not null references tenants(id) on delete cascade,
  name          text not null check (char_length(name) between 1 and 200),
  purpose       text not null default '' check (char_length(purpose) <= 4000),
  done_when     text[] not null default '{}',
  due_on        date,
  priorities    text not null default '' check (char_length(priorities) <= 4000),
  owner_id      text not null,
  status        text not null default 'active' check (status in ('planning', 'active', 'paused', 'done', 'dropped')),
  visibility    text not null default 'company' check (visibility in ('company', 'members')),
  meeting_keys  text[] not null default '{}',
  summary       text not null default '' check (char_length(summary) <= 4000),
  summary_at    timestamptz,
  created_by    text not null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index if not exists projects_status on projects (tenant_id, status, updated_at desc);

create table if not exists project_members (
  tenant_id   text not null references tenants(id) on delete cascade,
  project_id  text not null references projects(id) on delete cascade,
  user_id     text not null,
  role        text not null default 'member' check (role in ('owner', 'member')),
  note        text not null default '' check (char_length(note) <= 200),
  created_at  timestamptz not null default now(),
  primary key (tenant_id, project_id, user_id)
);
create index if not exists project_members_user on project_members (tenant_id, user_id);

create table if not exists project_tasks (
  id              text primary key,
  tenant_id       text not null references tenants(id) on delete cascade,
  project_id      text not null references projects(id) on delete cascade,
  parent_id       text,
  kind            text not null default 'task' check (kind in ('task', 'milestone')),
  title           text not null check (char_length(title) between 1 and 200),
  detail          text not null default '' check (char_length(detail) <= 4000),
  assignee_id     text not null default '',
  start_on        date,
  start_by_person boolean not null default false,
  due_on          date,
  due_by_person   boolean not null default false,
  estimate_days   integer not null default 1 check (estimate_days between 0 and 500),
  estimated       boolean not null default true,
  status          text not null default 'todo' check (status in ('todo', 'doing', 'review', 'done', 'blocked')),
  blocked_reason  text not null default '' check (char_length(blocked_reason) <= 1000),
  remaining_days  integer check (remaining_days between 0 and 500),
  done_at         timestamptz,
  moved_at        timestamptz not null default now(),
  -- 担当に知らせた時刻（担当が替わったら空に戻す。新しい担当には翌朝のまとめで知らせる。Q-619）
  told_at         timestamptz,
  sort            integer not null default 0,
  origin          text not null default 'person' check (origin in ('ai', 'person', 'meeting', 'talk')),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index if not exists project_tasks_project on project_tasks (tenant_id, project_id, sort);
create index if not exists project_tasks_assignee on project_tasks (tenant_id, assignee_id) where status <> 'done';

create table if not exists project_links (
  tenant_id   text not null references tenants(id) on delete cascade,
  project_id  text not null references projects(id) on delete cascade,
  from_id     text not null references project_tasks(id) on delete cascade,
  to_id       text not null references project_tasks(id) on delete cascade,
  primary key (tenant_id, from_id, to_id),
  check (from_id <> to_id)
);
create index if not exists project_links_project on project_links (tenant_id, project_id);

create table if not exists project_events (
  id          text primary key,
  tenant_id   text not null references tenants(id) on delete cascade,
  project_id  text not null references projects(id) on delete cascade,
  task_id     text,
  kind        text not null check (kind in ('report', 'comment', 'change', 'check', 'meeting', 'delay', 'plan')),
  text        text not null check (char_length(text) <= 4000),
  user_id     text not null,
  at          timestamptz not null default now(),
  -- 同じ記録を 2 度付けない（議事録の決定事項など。手で付けたものは空）
  source_id   text not null default ''
);
create index if not exists project_events_project on project_events (tenant_id, project_id, at desc);
create unique index if not exists project_events_source on project_events (tenant_id, project_id, source_id) where source_id <> '';

create table if not exists project_alerts (
  id            text primary key,
  tenant_id     text not null references tenants(id) on delete cascade,
  project_id    text not null references projects(id) on delete cascade,
  task_id       text not null references project_tasks(id) on delete cascade,
  kind          text not null check (kind in ('overdue', 'not_started', 'late_forecast')),
  impact        text not null check (impact in ('small', 'medium', 'large')),
  slip_days     integer not null default 0,
  remedies      text[] not null default '{}',
  asked_at      timestamptz,
  escalated_at  timestamptz,
  created_at    timestamptz not null default now(),
  resolved_at   timestamptz
);
-- 作業ごと・種類ごとに、解けるまで 1 つ
create unique index if not exists project_alerts_open on project_alerts (tenant_id, task_id, kind) where resolved_at is null;
create index if not exists project_alerts_project on project_alerts (tenant_id, project_id) where resolved_at is null;

create table if not exists project_asks (
  tenant_id   text not null references tenants(id) on delete cascade,
  user_id     text not null,
  day         date not null,
  primary key (tenant_id, user_id, day)
);

do $$
declare t text;
begin
  foreach t in array array['projects', 'project_members', 'project_tasks', 'project_links', 'project_events', 'project_alerts', 'project_asks'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists tenant_isolation on %I', t);
    execute format('create policy tenant_isolation on %I using (tenant_id = m2o_current_tenant()) with check (tenant_id = m2o_current_tenant())', t);
  end loop;
end $$;
grant select, insert, update, delete on projects, project_members, project_tasks, project_links, project_events, project_alerts, project_asks to m2office_app;
