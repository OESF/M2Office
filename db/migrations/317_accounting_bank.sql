-- 会計の「銀行に出す資料」と「打ち手の振り返り」（仕様書 第58.31.10節・第58.31.18節、ADR-0238）
--
-- bk_moves: 今月の読みから選んだ打ち手。選んだときの数字と見込みを残す。実際の数字は保存しない（開くたびに帳簿から計算する）。
-- bk_cash_plans の key に bank（銀行に出す会社の説明と、借りたいお金）を足す。
--
-- 巻き戻し: 前の版は、bk_moves と key = bank を読まない。消すなら drop table bk_moves; delete from bk_cash_plans where key = 'bank';

create table if not exists bk_moves (
  tenant_id   text not null references tenants(id) on delete cascade,
  id          text not null,
  -- {month, title, body, check, effect, start, before, expected, params}
  data        jsonb not null,
  created_by  text not null,
  created_at  timestamptz not null default now(),
  primary key (tenant_id, id)
);

alter table bk_moves enable row level security;
drop policy if exists tenant_isolation on bk_moves;
create policy tenant_isolation on bk_moves using (tenant_id = m2o_current_tenant()) with check (tenant_id = m2o_current_tenant());
grant select, insert, delete on bk_moves to m2office_app;

alter table bk_cash_plans drop constraint if exists bk_cash_plans_key_check;
alter table bk_cash_plans add constraint bk_cash_plans_key_check check (key in ('line', 'plans', 'notice', 'late', 'bank') or key ~ '^snap:[0-9]{4}-[0-9]{2}$');

-- 見本の帳簿を消すときに、足した表も空にする（移行 316 の関数に bk_moves を足したもの）
create or replace function m2o_bk_sample_remove(p_tenant text) returns integer
  language plpgsql set search_path = pg_catalog, public as $$
declare v jsonb; n integer; t text;
begin
  select sample into v from bk_state where tenant_id = p_tenant for update;
  if v is null then raise exception 'm2o_bk_sample:none' using errcode = 'check_violation'; end if;
  select count(*) into n from bk_entries where tenant_id = p_tenant;
  foreach t in array array['bk_periods', 'bk_bank_rows', 'bk_bank_files', 'bk_bank_accounts', 'bk_rules', 'bk_assets', 'bk_shares', 'bk_unit_marks', 'bk_unit_rules', 'bk_units', 'bk_budgets', 'bk_moves', 'bk_lines', 'bk_entries', 'bk_vouchers',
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
