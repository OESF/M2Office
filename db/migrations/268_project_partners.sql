-- プロジェクト管理の段 3（仕様書 第62.19節、第 0.770.0 版）。協力者（社外の人と、アカウントの無い社内の人）・協力者への問い合わせ・表の取り込み。
--
-- project_partners: プロジェクトごとの協力者（第62.19.1節。Q-633）。名前・会社・メールアドレスと、結んだ名刺（card_id）・人事の台帳（hr_employee_id）・社内の窓口（contact_id）
--   人事の台帳から写すのは名前とメールアドレスだけ（第30.4節 H-3 の例外。雇用形態・給与・連絡先のほかは持たない）
--   left_told_at: 結んだ従業員が辞めたことを責任者に知らせた時刻（1 度だけ）
-- project_partner_mails: 協力者への問い合わせ（第62.19.2節・第62.19.3節。Q-634・Q-635）。送ったメールのスレッドと、返事を読んだところまで
-- project_tasks に足す列 partner_id: 担当の協力者（社内の担当 assignee_id とどちらか 1 つ）
-- project_events の種類に partner（協力者とのやり取り）を足す
--
-- 巻き戻し: 前の版に戻しても動く（足した表と列は読まれない。協力者が担当の作業は、担当が空の作業に見える）。
--   消すなら drop table project_partner_mails, project_partners; と alter table project_tasks drop column partner_id;

create table if not exists project_partners (
  id              text primary key,
  tenant_id       text not null references tenants(id) on delete cascade,
  project_id      text not null references projects(id) on delete cascade,
  name            text not null check (char_length(name) between 1 and 100),
  company         text not null default '' check (char_length(company) <= 200),
  email           text not null default '' check (char_length(email) <= 320),
  card_id         text check (char_length(card_id) <= 200),
  hr_employee_id  text check (char_length(hr_employee_id) <= 200),
  contact_id      text not null default '',
  left_told_at    timestamptz,
  created_by      text not null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index if not exists project_partners_project on project_partners (tenant_id, project_id);
create index if not exists project_partners_hr on project_partners (tenant_id, hr_employee_id) where hr_employee_id is not null;

create table if not exists project_partner_mails (
  id          text primary key,
  tenant_id   text not null references tenants(id) on delete cascade,
  project_id  text not null references projects(id) on delete cascade,
  partner_id  text not null references project_partners(id) on delete cascade,
  sender_id   text not null,
  subject     text not null default '' check (char_length(subject) <= 300),
  thread_id   text check (char_length(thread_id) <= 300),
  task_ids    text[] not null default '{}',
  sent_at     timestamptz not null default now(),
  read_until  timestamptz,
  closed      boolean not null default false
);
create index if not exists project_partner_mails_open on project_partner_mails (tenant_id, closed, sent_at desc);

alter table project_tasks add column if not exists partner_id text not null default '' check (char_length(partner_id) <= 200);
create index if not exists project_tasks_partner on project_tasks (tenant_id, partner_id) where partner_id <> '';

-- 記録の種類に「協力者」（問い合わせと返事）を足す
alter table project_events drop constraint if exists project_events_kind_check;
alter table project_events add constraint project_events_kind_check
  check (kind in ('report', 'comment', 'change', 'check', 'meeting', 'delay', 'plan', 'away', 'linked', 'weekly', 'retro', 'consult', 'partner')) not valid;
-- 「not valid」: 移行は毎回すべて流し直すので、後の移行で種類を足しても止まらないようにする

alter table project_partners enable row level security;
drop policy if exists tenant_isolation on project_partners;
create policy tenant_isolation on project_partners using (tenant_id = m2o_current_tenant()) with check (tenant_id = m2o_current_tenant());
grant select, insert, update, delete on project_partners to m2office_app;

alter table project_partner_mails enable row level security;
drop policy if exists tenant_isolation on project_partner_mails;
create policy tenant_isolation on project_partner_mails using (tenant_id = m2o_current_tenant()) with check (tenant_id = m2o_current_tenant());
grant select, insert, update, delete on project_partner_mails to m2office_app;
