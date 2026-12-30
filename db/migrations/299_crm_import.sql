-- 顧客管理の段 3 の順 1（仕様書 第60.19.2節・第60.19.3節・第60.19.7節、ADR-0230）。外の CRM の取り込み。
--
-- crm_imports: 取り込み 1 回。渡されたファイル（読み終えたら中身は消し、名前だけを残す）、状態、結果、取り消しの結果。
-- crm_import_items: 取り込んだもの 1 つ。元の CRM の種類と ID（source_key）と、入った先（ref_id）。もう一度取り込んだときに、同じものを作らないために残す。
--   before_values と after_values は、取り消すときに元へ戻すためのもの。30 日で消す。
-- crm_accounts.phone: 会社の代表の電話（取り込んだもの）。crm_accounts.import_id / crm_deals.import_id: 取り込みで作ったときの、その取り込み。
-- crm_events の元に「取り込み」（import）、mail_opt_outs の経路に「取り込み」（import）を足す。
-- m2o_claim_crm_import: ワーカーが、次に進める取り込みか取り消しを 1 つ確保する。会社をまたいで見るのはこの関数だけで、中身は返さない。
--   途中で止まったもの（30 分動きが無い）は取り直す（何度も止まるものを失敗にするのは、ワーカーの処理の側）。
--
-- 巻き戻し: 足すだけなので、前の版に戻しても動く。前の版は、取り込んだ商談も確度の実績に数える。
--   消すなら drop function m2o_claim_crm_import(); drop table crm_import_items, crm_imports;
--   alter table crm_accounts drop column phone, drop column import_id; alter table crm_deals drop column import_id;

create table if not exists crm_imports (
  id            text primary key,
  tenant_id     text not null references tenants(id) on delete cascade,
  user_id       text not null,
  -- [{"name": ファイルの名前, "size": 大きさ, "key": 置き場の鍵（消したら空）}]
  files         jsonb not null default '[]',
  state         text not null default 'queued' check (state in ('queued', 'running', 'done', 'failed', 'undo_queued', 'undoing', 'undone')),
  report        jsonb,
  undo_report   jsonb,
  error         text not null default '' check (char_length(error) <= 500),
  tries         integer not null default 0,
  created_at    timestamptz not null default now(),
  touched_at    timestamptz not null default now(),
  finished_at   timestamptz,
  undone_at     timestamptz
);
create index if not exists crm_imports_recent on crm_imports (tenant_id, created_at desc);
create index if not exists crm_imports_waiting on crm_imports (touched_at) where state in ('queued', 'running', 'undo_queued', 'undoing');

create table if not exists crm_import_items (
  tenant_id     text not null references tenants(id) on delete cascade,
  import_id     text not null references crm_imports(id) on delete cascade,
  kind          text not null check (kind in ('company', 'person', 'deal', 'activity')),
  source_key    text not null check (char_length(source_key) <= 300),
  ref_id        text not null,
  -- 足した・空いている所を埋めた・同じものがあった
  action        text not null check (action in ('added', 'filled', 'matched')),
  before_values jsonb,
  after_values  jsonb,
  created_at    timestamptz not null default now(),
  primary key (tenant_id, import_id, kind, source_key)
);
create index if not exists crm_import_items_key on crm_import_items (tenant_id, kind, source_key);

do $$
declare t text;
begin
  foreach t in array array['crm_imports', 'crm_import_items'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists tenant_isolation on %I', t);
    execute format('create policy tenant_isolation on %I using (tenant_id = m2o_current_tenant()) with check (tenant_id = m2o_current_tenant())', t);
    execute format('grant select, insert, update, delete on %I to m2office_app', t);
  end loop;
end $$;

alter table crm_accounts add column if not exists phone text not null default '' check (char_length(phone) <= 100);
alter table crm_accounts add column if not exists import_id text;
alter table crm_deals add column if not exists import_id text;

alter table crm_events drop constraint if exists crm_events_source_check;
alter table crm_events add constraint crm_events_source_check
  check (source in ('cards', 'mail', 'calendar', 'reception', 'inquiries', 'sales', 'contracts', 'talk', 'followup', 'minutes', 'import')) not valid;

alter table mail_opt_outs drop constraint if exists mail_opt_outs_source_check;
alter table mail_opt_outs add constraint mail_opt_outs_source_check check (source in ('url', 'reply', 'import'));

create or replace function m2o_claim_crm_import() returns table (id text, tenant_id text, state text)
  language sql security definer set search_path = public as $$
  update crm_imports i
     set state = case when i.state in ('queued', 'running') then 'running' else 'undoing' end,
         tries = i.tries + 1, touched_at = now()
   where i.id = (
     select w.id from crm_imports w
      where (w.state in ('queued', 'undo_queued') or (w.state in ('running', 'undoing') and w.touched_at < now() - interval '30 minutes'))
        -- 同じ会社の取り込みは、1 つずつ進める
        and not exists (select 1 from crm_imports b where b.tenant_id = w.tenant_id and b.id <> w.id
                         and b.state in ('running', 'undoing') and b.touched_at >= now() - interval '30 minutes')
      order by w.created_at
      limit 1
      for update skip locked)
  returning i.id, i.tenant_id, i.state
$$;
revoke all on function m2o_claim_crm_import() from public;
grant execute on function m2o_claim_crm_import() to m2office_app;
