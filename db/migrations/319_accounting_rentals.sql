-- 個人事業会計の「不動産」（仕様書 第61.22.5節、ADR-0240）
--
-- bk_rentals: 貸している物件（借りている人との契約・ローンの内訳を含む）。
-- bk_rental_marks: 仕訳に付けた「不動産の分」の印。仕訳の行（bk_lines）とは別に持つので、締めた月の額・科目・日付には触れない。
-- bk_rental_rules: 次から同じ相手に使う覚え。
--
-- 巻き戻し: 前の版は、この 3 つの表を読まない。家賃の科目（rental-income など）は会社の足した科目として残る。消すなら drop table bk_rental_marks, bk_rental_rules, bk_rentals;

create table if not exists bk_rentals (
  tenant_id   text not null references tenants(id) on delete cascade,
  id          text not null,
  -- {name, kind, address, count, leases: [...], assetIds: [...], loan}
  data        jsonb not null,
  active      boolean not null default true,
  sort        integer not null default 0,
  updated_by  text not null,
  updated_at  timestamptz not null default now(),
  primary key (tenant_id, id)
);

create table if not exists bk_rental_marks (
  tenant_id   text not null references tenants(id) on delete cascade,
  entry_id    text not null,
  decided     text not null check (decided in ('user', 'party', 'tenant', 'ai')),
  -- 空は事業の分、'all' は不動産の共通、ほかは物件の ID。null は分からなかったもの
  target      text,
  -- 借りている人の契約。決まらなければ空
  lease_id    text not null default '',
  pct         integer not null default 100 check (pct between 0 and 100),
  why         text not null default '',
  updated_by  text not null,
  updated_at  timestamptz not null default now(),
  primary key (tenant_id, entry_id),
  foreign key (tenant_id, entry_id) references bk_entries(tenant_id, id) on delete cascade
);

create table if not exists bk_rental_rules (
  tenant_id   text not null references tenants(id) on delete cascade,
  key         text not null check (char_length(key) between 1 and 160),
  name        text not null check (char_length(name) between 1 and 120),
  target      text not null,
  lease_id    text not null default '',
  pct         integer not null default 100 check (pct between 0 and 100),
  updated_by  text not null,
  updated_at  timestamptz not null default now(),
  primary key (tenant_id, key)
);

do $$
declare t text;
begin
  foreach t in array array['bk_rentals', 'bk_rental_marks', 'bk_rental_rules'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists tenant_isolation on %I', t);
    execute format('create policy tenant_isolation on %I using (tenant_id = m2o_current_tenant()) with check (tenant_id = m2o_current_tenant())', t);
    execute format('grant select, insert, update, delete on %I to m2office_app', t);
  end loop;
end $$;

-- 見本の帳簿を消すときに、足した表も空にする（移行 317 の関数に 3 つの表を足したもの）
create or replace function m2o_bk_sample_remove(p_tenant text) returns integer
  language plpgsql set search_path = pg_catalog, public as $$
declare v jsonb; n integer; t text;
begin
  select sample into v from bk_state where tenant_id = p_tenant for update;
  if v is null then raise exception 'm2o_bk_sample:none' using errcode = 'check_violation'; end if;
  select count(*) into n from bk_entries where tenant_id = p_tenant;
  foreach t in array array['bk_periods', 'bk_bank_rows', 'bk_bank_files', 'bk_bank_accounts', 'bk_rules', 'bk_assets', 'bk_shares', 'bk_unit_marks', 'bk_unit_rules', 'bk_units', 'bk_budgets', 'bk_moves', 'bk_rental_marks', 'bk_rental_rules', 'bk_rentals', 'bk_lines', 'bk_entries', 'bk_vouchers',
                           'bk_advice', 'bk_notes', 'bk_closings', 'bk_filers', 'bk_returns', 'bk_outlooks', 'bk_loans', 'bk_cash_plans', 'bk_repeats', 'bk_party_names', 'bk_opening_parts', 'bk_tax_answers', 'bk_deadlines', 'bk_state', 'bk_accounts'] loop
    execute format('delete from %I where tenant_id = $1', t) using p_tenant;
  end loop;
  -- 操作の記録は、見本を入れた後の分だけを消す
  delete from bk_events where tenant_id = p_tenant and id > coalesce((v->'before'->>'lastEvent')::bigint, 0);
  insert into bk_accounts (tenant_id, id, name, section, role, tax, variable, active, sort, kin)
    select p_tenant, a.id, a.name, a.section, a.role, a.tax, a.variable, a.active, a.sort, a.kin
      from jsonb_to_recordset(coalesce(v->'before'->'accounts', '[]')) as a(id text, name text, section text, role text, tax text, variable boolean, active boolean, sort integer, kin text);
  return n;
end $$;
revoke all on function m2o_bk_sample_remove(text) from public;
