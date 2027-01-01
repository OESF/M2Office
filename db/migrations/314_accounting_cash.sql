-- 会計の「お金の予定」（仕様書 第58.31.3節・第58.31.4節・第58.31.8節、ADR-0238）
--
-- bk_loans: 借入の契約と、返済の予定表（読み取った元のファイルは会社のファイルの置き場）。
-- bk_cash_plans: お金の予定について会社が決めたことと、知らせた記録。先の額は保存しない（開くたびに帳簿から計算する）。
--   key = line（知らせる境目）・plans（個人事業の会社が足した予定）・notice（最後に知らせた日と額）・snap:YYYY-MM（その月の初めに見込んだ、月の終わりの額）
-- bk_vouchers.due_on: 受け取った書類に書いてある支払期限。
--
-- 巻き戻し: 前の版に戻しても動く（足した表と列は読まれない）。消すなら drop table bk_cash_plans, bk_loans; alter table bk_vouchers drop column due_on;

alter table bk_vouchers add column if not exists due_on date;

create table if not exists bk_loans (
  tenant_id    text not null references tenants(id) on delete cascade,
  id           text not null,
  lender       text not null check (char_length(lender) between 1 and 80),
  amount       bigint not null check (amount > 0),
  borrowed_on  date,
  account_id   text not null,
  -- 返済の 1 回ずつ [{on, principal, interest, balance}]
  rows         jsonb not null,
  kind         text not null check (kind in ('png', 'jpeg', 'webp', 'pdf')),
  name         text not null default '' check (char_length(name) <= 200),
  created_by   text not null,
  created_at   timestamptz not null default now(),
  primary key (tenant_id, id)
);

create table if not exists bk_cash_plans (
  tenant_id   text not null references tenants(id) on delete cascade,
  key         text not null check (key in ('line', 'plans', 'notice') or key ~ '^snap:[0-9]{4}-[0-9]{2}$'),
  data        jsonb not null,
  updated_by  text,
  updated_at  timestamptz not null default now(),
  primary key (tenant_id, key)
);

do $$
declare t text;
begin
  foreach t in array array['bk_loans', 'bk_cash_plans'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists tenant_isolation on %I', t);
    execute format('create policy tenant_isolation on %I using (tenant_id = m2o_current_tenant()) with check (tenant_id = m2o_current_tenant())', t);
  end loop;
end $$;
grant select, insert, delete on bk_loans to m2office_app;
grant select, insert, update, delete on bk_cash_plans to m2office_app;

-- 見本の帳簿を消すときに、足した表も空にする（移行 262 の関数に 2 つの表を足したもの）
create or replace function m2o_bk_sample_remove(p_tenant text) returns integer
  language plpgsql set search_path = pg_catalog, public as $$
declare v jsonb; n integer; t text;
begin
  select sample into v from bk_state where tenant_id = p_tenant for update;
  if v is null then raise exception 'm2o_bk_sample:none' using errcode = 'check_violation'; end if;
  select count(*) into n from bk_entries where tenant_id = p_tenant;
  foreach t in array array['bk_periods', 'bk_bank_rows', 'bk_bank_files', 'bk_bank_accounts', 'bk_rules', 'bk_assets', 'bk_shares', 'bk_lines', 'bk_entries', 'bk_vouchers',
                           'bk_advice', 'bk_notes', 'bk_closings', 'bk_filers', 'bk_returns', 'bk_outlooks', 'bk_loans', 'bk_cash_plans', 'bk_tax_answers', 'bk_deadlines', 'bk_state', 'bk_accounts'] loop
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
