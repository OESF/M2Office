-- 会計の「部門」と「予算」（仕様書 第58.31.5節・第58.31.6節、ADR-0238）
--
-- bk_units: 部門（店・事業・拠点）。
-- bk_unit_marks: 仕訳に付けた部門。仕訳の行（bk_lines）とは別に持つので、締めた月の額・科目・日付には触れない。
-- bk_unit_rules: 次から同じ分け方にする覚え（相手か科目）。
-- bk_budgets: 年度の予算。下書きは年度に 1 つ（version = 0）、決めた予算は番号を付けて残す。決めたものは書き換えない。
--
-- 巻き戻し: 前の版は、この 4 つの表を読まない。帳簿の額と合計は変わらない。消すなら drop table bk_unit_marks, bk_unit_rules, bk_units, bk_budgets;

create table if not exists bk_units (
  tenant_id    text not null references tenants(id) on delete cascade,
  id           text not null,
  name         text not null check (char_length(name) between 1 and 20),
  departments  jsonb not null default '[]',
  bank_ids     jsonb not null default '[]',
  active       boolean not null default true,
  sort         integer not null default 0,
  created_at   timestamptz not null default now(),
  primary key (tenant_id, id),
  unique (tenant_id, name)
);

create table if not exists bk_unit_marks (
  tenant_id   text not null references tenants(id) on delete cascade,
  entry_id    text not null,
  decided     text not null check (decided in ('user', 'party', 'account', 'person', 'bank', 'payroll')),
  -- {shares: [{unit, weight}], rows: [部門の ID] か null, parts: [{accountId, unit, amount}] か null, shape}
  data        jsonb not null,
  updated_by  text not null,
  updated_at  timestamptz not null default now(),
  primary key (tenant_id, entry_id),
  foreign key (tenant_id, entry_id) references bk_entries(tenant_id, id) on delete cascade
);

create table if not exists bk_unit_rules (
  tenant_id   text not null references tenants(id) on delete cascade,
  key         text not null check (char_length(key) between 1 and 160),
  name        text not null check (char_length(name) between 1 and 120),
  shares      jsonb not null,
  updated_by  text not null,
  updated_at  timestamptz not null default now(),
  primary key (tenant_id, key)
);

create table if not exists bk_budgets (
  tenant_id   text not null references tenants(id) on delete cascade,
  id          text not null,
  year_to     text not null check (year_to ~ '^[0-9]{4}-[0-9]{2}$'),
  version     integer not null check (version >= 0),
  -- {base: [{accountId, unit, months}], changes: [...], notes: [...]}
  data        jsonb not null,
  rev         integer not null default 1,
  created_by  text not null,
  created_at  timestamptz not null default now(),
  decided_by  text,
  decided_at  timestamptz,
  primary key (tenant_id, id),
  unique (tenant_id, year_to, version),
  check ((version = 0) = (decided_at is null))
);

do $$
declare t text;
begin
  foreach t in array array['bk_units', 'bk_unit_marks', 'bk_unit_rules', 'bk_budgets'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists tenant_isolation on %I', t);
    execute format('create policy tenant_isolation on %I using (tenant_id = m2o_current_tenant()) with check (tenant_id = m2o_current_tenant())', t);
    execute format('grant select, insert, update, delete on %I to m2office_app', t);
  end loop;
end $$;

-- 見本の帳簿を消すときに、足した表も空にする（移行 315 の関数に 4 つの表を足したもの）
create or replace function m2o_bk_sample_remove(p_tenant text) returns integer
  language plpgsql set search_path = pg_catalog, public as $$
declare v jsonb; n integer; t text;
begin
  select sample into v from bk_state where tenant_id = p_tenant for update;
  if v is null then raise exception 'm2o_bk_sample:none' using errcode = 'check_violation'; end if;
  select count(*) into n from bk_entries where tenant_id = p_tenant;
  foreach t in array array['bk_periods', 'bk_bank_rows', 'bk_bank_files', 'bk_bank_accounts', 'bk_rules', 'bk_assets', 'bk_shares', 'bk_unit_marks', 'bk_unit_rules', 'bk_units', 'bk_budgets', 'bk_lines', 'bk_entries', 'bk_vouchers',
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
