-- 顧客管理の段 3 の順 3（仕様書 第60.19.5節・第60.19.7節）。満足度の調べ。
--
-- crm_survey_batches: 1 回に承認するまとまり（1 週間分）。承認する人・差出人が窓口のアカウントか・進み具合。
--   kind = 'mark' は、その週に選び終えた印（だれにも聞かないと決めた週も、翌日にもう一度選ばないため）。
-- crm_surveys: 満足度の 1 通。お客様・相手・きっかけ・問い・送った日時と、答え（1〜5）・一言・答えた日時。
--   まとめたお客様は、読むときに先をたどる（account_id は書き換えない）。
-- crm_events の種類に「満足度を聞いた」「満足度の答え」、元に「満足度」（survey）を足す。
--
-- 巻き戻し: 足すだけなので、前の版に戻しても動く（前の版は、足した出来事の名前を出せない。
--   戻すなら delete from crm_events where source = 'survey'; も行う）。前の版では、答えのページは「見つかりません」になる。
--   消すなら drop table crm_surveys, crm_survey_batches;

create table if not exists crm_survey_batches (
  id           text primary key,
  tenant_id    text not null references tenants(id) on delete cascade,
  kind         text not null default 'ask' check (kind in ('ask', 'mark')),
  -- 承認する人（窓口のアカウントから送るなら営業の責任者、担当の Gmail から送るなら本人）。印では空
  user_id      text not null default '',
  from_mailbox boolean not null default false,
  status       text not null default 'draft' check (status in ('draft', 'sending', 'done')),
  run_id       text,
  created_at   timestamptz not null default now()
);
create index if not exists crm_survey_batches_recent on crm_survey_batches (tenant_id, kind, created_at desc);

create table if not exists crm_surveys (
  id           text primary key,
  tenant_id    text not null references tenants(id) on delete cascade,
  batch_id     text not null references crm_survey_batches(id) on delete cascade,
  account_id   text not null references crm_accounts(id) on delete cascade,
  -- アドレスを取った名刺（問い合わせと書類のアドレスなら null）
  contact_id   text,
  trigger      text not null check (trigger in ('delivery', 'inquiry')),
  trigger_id   text not null check (char_length(trigger_id) <= 200),
  name         text not null default '' check (char_length(name) <= 200),
  company      text not null default '' check (char_length(company) <= 200),
  email        text not null check (char_length(email) <= 320),
  subject      text not null default '' check (char_length(subject) <= 200),
  lead         text not null default '' check (char_length(lead) <= 1000),
  question     text not null default '' check (char_length(question) <= 300),
  state        text not null default 'draft' check (state in ('draft', 'removed', 'sending', 'sent', 'skipped', 'failed')),
  reason       text not null default '' check (char_length(reason) <= 300),
  sent_at      timestamptz,
  score        smallint check (score between 1 and 5),
  comment      text not null default '' check (char_length(comment) <= 1000),
  answered_at  timestamptz,
  -- AI が一言を読んだ日時（答え直したら null に戻す）
  read_at      timestamptz,
  created_at   timestamptz not null default now(),
  -- 同じ納品・同じ問い合わせについて、同じ人に 2 度聞かない
  unique (tenant_id, trigger, trigger_id, email)
);
create index if not exists crm_surveys_batch on crm_surveys (tenant_id, batch_id);
create index if not exists crm_surveys_email on crm_surveys (tenant_id, email, sent_at desc);
create index if not exists crm_surveys_account on crm_surveys (tenant_id, account_id);

alter table crm_survey_batches enable row level security;
drop policy if exists tenant_isolation on crm_survey_batches;
create policy tenant_isolation on crm_survey_batches using (tenant_id = m2o_current_tenant()) with check (tenant_id = m2o_current_tenant());
grant select, insert, update, delete on crm_survey_batches to m2office_app;

alter table crm_surveys enable row level security;
drop policy if exists tenant_isolation on crm_surveys;
create policy tenant_isolation on crm_surveys using (tenant_id = m2o_current_tenant()) with check (tenant_id = m2o_current_tenant());
grant select, insert, update, delete on crm_surveys to m2office_app;

alter table crm_events drop constraint if exists crm_events_source_check;
alter table crm_events add constraint crm_events_source_check
  check (source in ('cards', 'mail', 'calendar', 'reception', 'inquiries', 'sales', 'contracts', 'talk', 'followup', 'minutes', 'import', 'outreach', 'survey'));
