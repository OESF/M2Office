-- プロジェクト管理の段 1 の残り（仕様書 第62.17節、第 0.767.0 版）。
--
-- project_task_refs: 作業に結んだもの（M2Office の画面のもの・Google のファイル）。
--   M2Office のものは、監査の記録で、その ID を対象にした操作（作った・出した・直した など）を作業の記録に写す（第62.6節）。
--   seen_at は、そこまでの監査の記録を写した時刻。Google のファイルは結ぶだけで、記録は写さない。
-- project_events.kind に 2 つ足す: away（休む・抜ける・引き継ぎの案。第62.8節）と linked（結んだものの出来事）。
--
-- 巻き戻し: 前の版に戻しても動く（足した表は読まれない。away と linked の記録は前の版の画面では種類の名前が出ないだけ）。
--   消すなら drop table project_task_refs; と、project_events の away・linked の行を消してから kind の制約を前の 7 つに戻す。

create table if not exists project_task_refs (
  id          text primary key,
  tenant_id   text not null references tenants(id) on delete cascade,
  project_id  text not null references projects(id) on delete cascade,
  task_id     text not null references project_tasks(id) on delete cascade,
  -- M2Office の画面の種類（sales・contracts など）か google
  kind        text not null check (char_length(kind) between 1 and 40),
  ref_id      text not null check (char_length(ref_id) between 1 and 200),
  url         text not null check (char_length(url) <= 2000),
  title       text not null default '' check (char_length(title) <= 200),
  created_by  text not null,
  created_at  timestamptz not null default now(),
  seen_at     timestamptz not null default now()
);
create unique index if not exists project_task_refs_task on project_task_refs (tenant_id, task_id, kind, ref_id);
create index if not exists project_task_refs_project on project_task_refs (tenant_id, project_id);

-- 監査の記録を対象の ID で引く（結んだものの出来事を写すため）
create index if not exists audit_target_idx on audit_events (tenant_id, target_id, occurred_at);

-- 移行は毎回すべて流すため、後で足した種類（移行 266 の weekly・retro）の行があっても止まらないよう、ここでは確かめない（最後の形は移行 266）
alter table project_events drop constraint if exists project_events_kind_check;
alter table project_events add constraint project_events_kind_check
  check (kind in ('report', 'comment', 'change', 'check', 'meeting', 'delay', 'plan', 'away', 'linked')) not valid;

alter table project_task_refs enable row level security;
drop policy if exists tenant_isolation on project_task_refs;
create policy tenant_isolation on project_task_refs using (tenant_id = m2o_current_tenant()) with check (tenant_id = m2o_current_tenant());
grant select, insert, update, delete on project_task_refs to m2office_app;
