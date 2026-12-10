-- 宣言で作る拡張機能の表の記録（仕様書 第50.4節・第50.9節、ADR-0154、Q-394・Q-395）
--
-- 拡張機能ごとに表を作らず、会社ごとに分けた共通の置き場 1 つに置く。どの記録にも会社の ID・拡張機能・表の鍵を持たせ、
-- 会社の境界は行単位の制限でも効かせる（不変則 I-2）。項目の値は JSON で持ち、宣言に合わせて処理の側で確かめてから書く。
-- 足す・直す・消すは、誰がいつ行ったかとともに追記で残す。消すのは削除の印を付けるだけで、30 日は戻せる。
-- 拡張機能を削除したときは、表のデータを 30 日残し、そのうちは拡張機能を戻せばデータも戻る（Q-394）。
-- 自社専用の拡張機能の版は、直すたびに残し、前の版に戻せる（第50.9節）。
--
-- 巻き戻し: 前の版に戻しても動く（足した表は読まれない）。消すなら
--   drop table extension_record_changes, extension_records, extension_removals, extension_field_removals, tenant_extension_versions;

create table if not exists extension_records (
  id            text primary key,
  tenant_id     text not null references tenants(id) on delete cascade,
  extension_id  text not null,
  table_key     text not null,
  data          jsonb not null default '{}'::jsonb,
  -- 人の項目に入っている人（見える範囲「人の項目の人」で使う）
  people        text[] not null default '{}',
  -- 探すときに使う項目をつないだ文字（小文字）
  search_text   text not null default '',
  created_by    text not null,
  updated_by    text not null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  deleted_at    timestamptz,
  deleted_by    text
);
create index if not exists extension_records_table_idx on extension_records (tenant_id, extension_id, table_key, created_at desc);
create index if not exists extension_records_deleted_idx on extension_records (tenant_id, deleted_at) where deleted_at is not null;

create table if not exists extension_record_changes (
  id            bigserial primary key,
  tenant_id     text not null references tenants(id) on delete cascade,
  record_id     text not null,
  extension_id  text not null,
  table_key     text not null,
  action        text not null check (action in ('create', 'update', 'delete', 'restore')),
  before        jsonb,
  after         jsonb,
  changed_by    text not null,
  changed_at    timestamptz not null default now()
);
create index if not exists extension_record_changes_record_idx on extension_record_changes (tenant_id, record_id, changed_at);

-- 削除した拡張機能（表のデータを 30 日残す。Q-394）
create table if not exists extension_removals (
  tenant_id     text not null references tenants(id) on delete cascade,
  extension_id  text not null,
  removed_by    text not null,
  removed_at    timestamptz not null default now(),
  primary key (tenant_id, extension_id)
);

-- 版を上げて消した項目（値は 30 日残し、そのうちは戻せる。第50.9節）
create table if not exists extension_field_removals (
  tenant_id     text not null references tenants(id) on delete cascade,
  extension_id  text not null,
  table_key     text not null,
  field_key     text not null,
  removed_at    timestamptz not null default now(),
  primary key (tenant_id, extension_id, table_key, field_key)
);

-- 自社専用の拡張機能の版（直すたびに残す。前の版に戻せる。第50.9節）
create table if not exists tenant_extension_versions (
  tenant_id     text not null references tenants(id) on delete cascade,
  extension_id  text not null,
  version       text not null,
  files         jsonb not null,
  size_bytes    integer not null,
  note          text not null default '',
  saved_by      text not null,
  saved_at      timestamptz not null default now(),
  primary key (tenant_id, extension_id, version)
);

do $$
declare t text;
begin
  foreach t in array array['extension_records', 'extension_record_changes', 'extension_removals', 'extension_field_removals', 'tenant_extension_versions'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists tenant_isolation on %I', t);
    execute format('create policy tenant_isolation on %I using (tenant_id = m2o_current_tenant()) with check (tenant_id = m2o_current_tenant())', t);
    execute format('grant select, insert, update, delete on %I to m2office_app', t);
  end loop;
end $$;
grant usage, select on sequence extension_record_changes_id_seq to m2office_app;
