-- 会計の「相手ごと」（仕様書 第58.31.7節〜第58.31.9節、ADR-0238）
--
-- bk_repeats: 毎月の仕訳（3 か月続けて同じ仕訳が手で入ったら帳簿から見つける。会話からも足せる）。やめたものも残し、同じ仕訳をまた見つけないようにする。
-- bk_party_names: 人が直した、相手の名前のまとめ（名前の鍵 → まとめ先の名前）。
-- bk_opening_parts: 始めの残高の、相手ごとの内訳。
-- bk_entries: もとに repeat（毎月の仕訳）、決め方に near（額に差のある対応）を足す。
-- bk_cash_plans の鍵に late（遅れを知らせた請求書と、送ったたずねるメールの記録）を足す。
--
-- 巻き戻し: 前の版は、もとが repeat・決め方が near の仕訳の呼び方を知らない（一覧の印が空になるだけで、額と合計は変わらない）。
--   消すなら drop table bk_repeats, bk_party_names, bk_opening_parts;

create table if not exists bk_repeats (
  tenant_id    text not null references tenants(id) on delete cascade,
  id           text not null,
  party        text not null default '' check (char_length(party) <= 80),
  memo         text not null default '' check (char_length(memo) <= 200),
  -- 1 か月分の行 [{side, accountId, amount, tax, taxAmount, ref}]
  lines        jsonb not null,
  day          integer not null check (day between 1 and 31),
  from_month   text not null check (from_month ~ '^[0-9]{4}-[0-9]{2}$'),
  to_month     text check (to_month ~ '^[0-9]{4}-[0-9]{2}$'),
  total        bigint check (total > 0),
  found        boolean not null,
  stopped_at   timestamptz,
  created_by   text not null,
  created_at   timestamptz not null default now(),
  primary key (tenant_id, id)
);

create table if not exists bk_party_names (
  tenant_id   text not null references tenants(id) on delete cascade,
  key         text not null check (char_length(key) between 1 and 120),
  name_from   text not null check (char_length(name_from) between 1 and 120),
  name_to     text not null check (char_length(name_to) between 1 and 120),
  updated_by  text not null,
  updated_at  timestamptz not null default now(),
  primary key (tenant_id, key)
);

create table if not exists bk_opening_parts (
  tenant_id   text not null references tenants(id) on delete cascade,
  account_id  text not null,
  name        text not null check (char_length(name) between 1 and 120),
  amount      bigint not null,
  primary key (tenant_id, account_id, name)
);

do $$
declare t text;
begin
  foreach t in array array['bk_repeats', 'bk_party_names', 'bk_opening_parts'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists tenant_isolation on %I', t);
    execute format('create policy tenant_isolation on %I using (tenant_id = m2o_current_tenant()) with check (tenant_id = m2o_current_tenant())', t);
    execute format('grant select, insert, update, delete on %I to m2office_app', t);
  end loop;
end $$;

alter table bk_entries drop constraint if exists bk_entries_source_check;
alter table bk_entries add constraint bk_entries_source_check check (source in ('opening', 'invoice', 'expense', 'payroll', 'bank', 'voucher', 'manual', 'closing', 'share', 'repeat'));
alter table bk_entries drop constraint if exists bk_entries_decided_check;
alter table bk_entries add constraint bk_entries_decided_check check (decided in ('record', 'near', 'rule', 'ai', 'user', 'unknown'));
alter table bk_cash_plans drop constraint if exists bk_cash_plans_key_check;
alter table bk_cash_plans add constraint bk_cash_plans_key_check check (key in ('line', 'plans', 'notice', 'late') or key ~ '^snap:[0-9]{4}-[0-9]{2}$') not valid;

-- 見本の帳簿を消すときに、足した表も空にする（移行 314 の関数に 3 つの表を足したもの）
create or replace function m2o_bk_sample_remove(p_tenant text) returns integer
  language plpgsql set search_path = pg_catalog, public as $$
declare v jsonb; n integer; t text;
begin
  select sample into v from bk_state where tenant_id = p_tenant for update;
  if v is null then raise exception 'm2o_bk_sample:none' using errcode = 'check_violation'; end if;
  select count(*) into n from bk_entries where tenant_id = p_tenant;
  foreach t in array array['bk_periods', 'bk_bank_rows', 'bk_bank_files', 'bk_bank_accounts', 'bk_rules', 'bk_assets', 'bk_shares', 'bk_lines', 'bk_entries', 'bk_vouchers',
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
