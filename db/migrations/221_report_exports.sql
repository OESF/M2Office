-- 画面の報告の書き出し（仕様書 第52章、ADR-0158、Q-426〜Q-430）
--
-- 画面にできあがった報告を、Google ドキュメント・スプレッドシート・PDF・Word・Excel にして、
-- 本人のドライブ（既定の置き場か、本人が選んだフォルダ）か手元へ書き出す。
-- report_exports        書き出したファイルと、もとの報告の組み合わせ（作り直しで同じファイルを入れ替えるため。第52.6節）
-- report_export_prefs   人ごと・報告の種類ごとの、前回の形と置き場（第52.4節）
-- report_export_folders M2Office が本人のドライブに作った既定の置き場のフォルダ（「M2Office」と、報告の種類ごとのフォルダ。Q-428）
-- どれも本人のもの。会社の境界は行単位の制限でも効かせ、本人の境界は処理の側で必ず本人の ID で絞る。
--
-- 巻き戻し: 前の版に戻しても動く（足した表は読まれない）。
-- 消すなら drop table report_exports; drop table report_export_prefs; drop table report_export_folders;

create table if not exists report_exports (
  id            text primary key,
  tenant_id     text not null references tenants(id) on delete cascade,
  user_id       text not null,
  source_kind   text not null,
  source_id     text not null,
  part          text not null default '',
  format        text not null check (format in ('gdoc', 'gsheet', 'pdf', 'docx', 'xlsx')),
  folder_id     text not null,
  folder_name   text not null default '',
  file_id       text not null,
  file_name     text not null,
  url           text,
  external      boolean not null default false,
  created_at    timestamptz not null default now(),
  written_at    timestamptz not null default now()
);
create index if not exists report_exports_source_idx on report_exports (tenant_id, user_id, source_kind, source_id, part, format, folder_id, written_at desc);

create table if not exists report_export_prefs (
  tenant_id     text not null references tenants(id) on delete cascade,
  user_id       text not null,
  source_kind   text not null,
  format        text not null check (format in ('gdoc', 'gsheet', 'pdf', 'docx', 'xlsx')),
  destination   text not null check (destination in ('default', 'folder', 'download')),
  folder_id     text,
  folder_name   text not null default '',
  updated_at    timestamptz not null default now(),
  primary key (tenant_id, user_id, source_kind)
);

create table if not exists report_export_folders (
  tenant_id     text not null references tenants(id) on delete cascade,
  user_id       text not null,
  key           text not null,
  folder_id     text not null,
  updated_at    timestamptz not null default now(),
  primary key (tenant_id, user_id, key)
);

alter table report_exports enable row level security;
drop policy if exists tenant_isolation on report_exports;
create policy tenant_isolation on report_exports using (tenant_id = m2o_current_tenant()) with check (tenant_id = m2o_current_tenant());
grant select, insert, update, delete on report_exports to m2office_app;

alter table report_export_prefs enable row level security;
drop policy if exists tenant_isolation on report_export_prefs;
create policy tenant_isolation on report_export_prefs using (tenant_id = m2o_current_tenant()) with check (tenant_id = m2o_current_tenant());
grant select, insert, update, delete on report_export_prefs to m2office_app;

alter table report_export_folders enable row level security;
drop policy if exists tenant_isolation on report_export_folders;
create policy tenant_isolation on report_export_folders using (tenant_id = m2o_current_tenant()) with check (tenant_id = m2o_current_tenant());
grant select, insert, update, delete on report_export_folders to m2office_app;
