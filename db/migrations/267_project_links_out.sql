-- プロジェクト管理の段 2 の後半（仕様書 第62.18節、第 0.769.0 版）。本人のカレンダー・受注からのプロジェクト・意思決定支援への受け渡し。
--
-- project_calendar_prefs: 自分の作業の期日と節目をカレンダーに入れるかの答え（1 度だけ聞く。第62.18.6節。Q-629）
-- project_calendar_events: M2Office が本人のカレンダーに入れた予定（直す・消すのは、ここにあるものだけ）。作業を消しても予定を消せるよう、作業への外部キーは置かない
-- projects に足す列:
--   source_kind・source_id・source_title: 作った元（顧客管理の商談 `crm-deal` か、販売の受注 `sales-order`。第62.18.8節。Q-630）
--   consult_id・consult_done: 意思決定支援の相談（いちばん新しいもの）と、結論を記録に残したか（第62.18.9節。Q-631）
-- project_events の種類に consult を足す
--
-- 巻き戻し: 前の版に戻しても動く（足した表と列は読まれない。入れた予定はカレンダーに残るので、戻す前に本人が「入れない」に変えると消える）。
--   消すなら drop table project_calendar_events, project_calendar_prefs; と
--   alter table projects drop column source_kind, drop column source_id, drop column source_title, drop column consult_id, drop column consult_done;

create table if not exists project_calendar_prefs (
  tenant_id   text not null references tenants(id) on delete cascade,
  user_id     text not null,
  choice      text not null check (choice in ('yes', 'no')),
  decided_at  timestamptz not null default now(),
  primary key (tenant_id, user_id)
);

create table if not exists project_calendar_events (
  tenant_id   text not null references tenants(id) on delete cascade,
  user_id     text not null,
  item_id     text not null,
  event_id    text not null check (char_length(event_id) <= 300),
  day         date not null,
  title       text not null check (char_length(title) <= 300),
  updated_at  timestamptz not null default now(),
  primary key (tenant_id, user_id, item_id)
);

alter table projects add column if not exists source_kind text not null default '' check (source_kind in ('', 'crm-deal', 'sales-order'));
alter table projects add column if not exists source_id text not null default '' check (char_length(source_id) <= 200);
alter table projects add column if not exists source_title text not null default '' check (char_length(source_title) <= 300);
alter table projects add column if not exists consult_id text;
alter table projects add column if not exists consult_done boolean not null default false;

-- 記録の種類に「相談」（意思決定支援への受け渡しと結論）を足す
alter table project_events drop constraint if exists project_events_kind_check;
alter table project_events add constraint project_events_kind_check
  check (kind in ('report', 'comment', 'change', 'check', 'meeting', 'delay', 'plan', 'away', 'linked', 'weekly', 'retro', 'consult')) not valid;
-- 「not valid」: 移行は毎回すべて流し直すので、後の移行（268 で partner を足す）の記録があっても止まらないようにする

alter table project_calendar_prefs enable row level security;
drop policy if exists tenant_isolation on project_calendar_prefs;
create policy tenant_isolation on project_calendar_prefs using (tenant_id = m2o_current_tenant()) with check (tenant_id = m2o_current_tenant());
grant select, insert, update, delete on project_calendar_prefs to m2office_app;

alter table project_calendar_events enable row level security;
drop policy if exists tenant_isolation on project_calendar_events;
create policy tenant_isolation on project_calendar_events using (tenant_id = m2o_current_tenant()) with check (tenant_id = m2o_current_tenant());
grant select, insert, update, delete on project_calendar_events to m2office_app;
