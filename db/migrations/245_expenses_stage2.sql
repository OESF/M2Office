-- 経費の精算の段 2（仕様書 第57.4節・第57.5.1節・第57.6.4節・第57.8.0節、第 0.725.0 版）。
--
-- exp_items.checks: 規程・定期の区間と合わない所の言葉（元の文を添える）。
-- exp_items.pay_run_id・pay_month: 給与で返したときの、給与の回と支給月。給与の確定と同じ処理で書く。
--   給与の表への外部キーは張らない（人事区画のデータと切り離し、経費の記録を 10 年残すため）。
-- exp_passes: 人ごとの定期の区間（1 人 1 行。中身は 3 つまでの並び）。
-- exp_state: 会社ごとに 1 行。規程から読み取った決まりと、締め日を知らせた記録。
--
-- 巻き戻し: 前の版に戻しても動く（足した表と列は読まれない）。ただし、前の版の給与は経費を足さないので、戻している間は一覧で支払う。
--   消すなら drop table exp_state; drop table exp_passes; alter table exp_items drop column checks, drop column pay_run_id, drop column pay_month;

alter table exp_items add column if not exists checks jsonb not null default '[]';
alter table exp_items add column if not exists pay_run_id text;
alter table exp_items add column if not exists pay_month text check (pay_month ~ '^[0-9]{4}-[0-9]{2}$');

create table if not exists exp_passes (
  tenant_id    text not null references tenants(id) on delete cascade,
  person_kind  text not null check (person_kind in ('user', 'employee')),
  person_id    text not null,
  passes       jsonb not null default '[]',
  updated_at   timestamptz not null default now(),
  primary key (tenant_id, person_kind, person_id)
);

create table if not exists exp_state (
  tenant_id        text primary key references tenants(id) on delete cascade,
  rules            jsonb not null default '[]',
  rules_hash       text,
  rules_read_at    timestamptz,
  rules_error      text not null default '',
  reminded_close   date
);

do $$
declare t text;
begin
  foreach t in array array['exp_passes', 'exp_state'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists tenant_isolation on %I', t);
    execute format('create policy tenant_isolation on %I using (tenant_id = m2o_current_tenant()) with check (tenant_id = m2o_current_tenant())', t);
  end loop;
end $$;
grant select, insert, update, delete on exp_passes to m2office_app;
grant select, insert, update on exp_state to m2office_app;
