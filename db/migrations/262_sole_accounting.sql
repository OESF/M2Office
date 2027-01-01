-- 個人事業の会計（仕様書 第61章、ADR-0194）。段 1。帳簿の表は会計（第58章）と共通で、ここでは個人事業で足すものだけを作る。
--
-- 事業の形態は tenant_settings.company の businessForm に持つ（JSON の項目なので、列は足さない。無ければ人事・給与の設定の値を読む）。
-- bk_shares: 家事按分（第61.7節）。科目（と相手の言葉）ごとの、事業に使う割合と、その根拠。年度ごとに持ち、決めた年から後の年に使う。
--   割合は聞いた根拠からプログラムが計算する。人に表を作らせる画面は持たない（ADR-0028）。
-- bk_entries.source に 'share' を足す: 月の締めで、按分の事業でない分を事業主貸に移した仕訳。締め直すときは作り直す。
-- 見本の帳簿（第58.29節）を空か確かめる引き金と、丸ごと消す関数に bk_shares を足す。
--
-- 巻き戻し: 前の版に戻しても動く（足した表は読まれない。source が 'share' の仕訳は、前の版でもふつうの仕訳として足し算される）。
--   消すなら、按分の仕訳を取り消してから drop table bk_shares;（**帳簿と同じく 10 年残すので、先に持ち出す**）

create table if not exists bk_shares (
  tenant_id     text not null references tenants(id) on delete cascade,
  id            text not null,
  account_id    text not null,
  -- 相手の言葉（例: 電力会社の名前）。空なら、その科目のすべての支払い
  party         text not null default '' check (char_length(party) <= 80),
  -- 按分の対象の呼び方（例: 自宅の電気）
  label         text not null check (char_length(label) between 1 and 80),
  -- 事業に使う割合（%）
  business_pct  integer not null check (business_pct between 0 and 100),
  -- 根拠（聞いた答え・面積・距離・計算）。税務署に区分を示すために残す
  basis         text not null check (char_length(basis) between 1 and 1000),
  from_year     integer not null check (from_year between 2000 and 2100),
  updated_by    text not null,
  updated_at    timestamptz not null default now(),
  primary key (tenant_id, id)
);
create unique index if not exists bk_shares_target on bk_shares (tenant_id, account_id, party, from_year);

do $$
begin
  execute 'alter table bk_shares enable row level security';
  execute 'drop policy if exists tenant_isolation on bk_shares';
  execute 'create policy tenant_isolation on bk_shares using (tenant_id = m2o_current_tenant()) with check (tenant_id = m2o_current_tenant())';
end $$;
grant select, insert, update, delete on bk_shares to m2office_app;

-- 後の移行 315 で足したもと（repeat）の仕訳があっても、流し直しで止まらないよう、いまの行は確かめない（すぐ後に 315 が確かめる形に戻す）
alter table bk_entries drop constraint if exists bk_entries_source_check;
alter table bk_entries add constraint bk_entries_source_check check (source in ('opening', 'invoice', 'expense', 'payroll', 'bank', 'voucher', 'manual', 'closing', 'share')) not valid;

create or replace function m2o_bk_sample_guard() returns trigger language plpgsql as $$
begin
  if tg_op = 'UPDATE' then
    if new.sample is not distinct from old.sample then return new; end if;
    if old.sample is not null then raise exception 'm2o_bk_sample:fixed' using errcode = 'check_violation'; end if;
  elsif new.sample is null then
    return new;
  end if;
  if current_user = 'm2office_app' and new.tenant_id not like 'd-%' then
    raise exception 'm2o_bk_sample:role' using errcode = 'insufficient_privilege';
  end if;
  if exists (select 1 from bk_entries where tenant_id = new.tenant_id) or exists (select 1 from bk_vouchers where tenant_id = new.tenant_id)
     or exists (select 1 from bk_bank_accounts where tenant_id = new.tenant_id) or exists (select 1 from bk_assets where tenant_id = new.tenant_id)
     or exists (select 1 from bk_periods where tenant_id = new.tenant_id) or exists (select 1 from bk_rules where tenant_id = new.tenant_id)
     or exists (select 1 from bk_notes where tenant_id = new.tenant_id) or exists (select 1 from bk_advice where tenant_id = new.tenant_id)
     or exists (select 1 from bk_tax_answers where tenant_id = new.tenant_id) or exists (select 1 from bk_filers where tenant_id = new.tenant_id)
     or exists (select 1 from bk_closings where tenant_id = new.tenant_id) or exists (select 1 from bk_returns where tenant_id = new.tenant_id and answers <> '{}')
     or exists (select 1 from bk_outlooks where tenant_id = new.tenant_id and answers <> '{}') or exists (select 1 from bk_deadlines where tenant_id = new.tenant_id and data <> '{}')
     or exists (select 1 from bk_shares where tenant_id = new.tenant_id) then
    raise exception 'm2o_bk_sample:not_empty' using errcode = 'check_violation';
  end if;
  return new;
end $$;

create or replace function m2o_bk_sample_remove(p_tenant text) returns integer
  language plpgsql set search_path = pg_catalog, public as $$
declare v jsonb; n integer; t text;
begin
  select sample into v from bk_state where tenant_id = p_tenant for update;
  if v is null then raise exception 'm2o_bk_sample:none' using errcode = 'check_violation'; end if;
  select count(*) into n from bk_entries where tenant_id = p_tenant;
  foreach t in array array['bk_periods', 'bk_bank_rows', 'bk_bank_files', 'bk_bank_accounts', 'bk_rules', 'bk_assets', 'bk_shares', 'bk_lines', 'bk_entries', 'bk_vouchers',
                           'bk_advice', 'bk_notes', 'bk_closings', 'bk_filers', 'bk_returns', 'bk_outlooks', 'bk_tax_answers', 'bk_deadlines', 'bk_state', 'bk_accounts'] loop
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
