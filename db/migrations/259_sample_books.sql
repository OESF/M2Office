-- 会計の「見本の帳簿」（仕様書 第58.29節、ADR-0192）。デバッグとサポートのためだけのもので、利用者には公開しない。
--
-- bk_state.sample: 見本の印（版・場面・日付・入れた人と、入れる前の設定・科目）。印のある帳簿は、架空の会社の数字。
--   * 印は、帳簿が空のときにしか付けられない。後から外すことも、書き換えることもできない（本物の帳簿を「見本」にさせない）
--   * アプリのロールは、体験用の会社（d- で始まる ID）にしか印を付けられない
-- m2o_bk_sample_remove: 印のある帳簿だけを丸ごと消し、科目を入れる前に戻す。**アプリのロールにも運営のロールにも許さない**（所有者だけ）。
-- ops.demo_guests.books_scene: 体験版の会社に入れる見本の場面。
--
-- 巻き戻し: 前の版に戻しても動く（足した列は読まれない）。消すなら、見本を消してから関数・引き金・列を落とす。

alter table bk_state add column if not exists sample jsonb;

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
     or exists (select 1 from bk_outlooks where tenant_id = new.tenant_id and answers <> '{}') or exists (select 1 from bk_deadlines where tenant_id = new.tenant_id and data <> '{}') then
    raise exception 'm2o_bk_sample:not_empty' using errcode = 'check_violation';
  end if;
  return new;
end $$;
drop trigger if exists bk_state_sample on bk_state;
create trigger bk_state_sample before insert or update on bk_state for each row execute function m2o_bk_sample_guard();

-- 見本の帳簿を丸ごと消す。消した仕訳の数を返す。印が無ければ、何も消さずに断る
create or replace function m2o_bk_sample_remove(p_tenant text) returns integer
  language plpgsql set search_path = pg_catalog, public as $$
declare v jsonb; n integer; t text;
begin
  select sample into v from bk_state where tenant_id = p_tenant for update;
  if v is null then raise exception 'm2o_bk_sample:none' using errcode = 'check_violation'; end if;
  select count(*) into n from bk_entries where tenant_id = p_tenant;
  foreach t in array array['bk_periods', 'bk_bank_rows', 'bk_bank_files', 'bk_bank_accounts', 'bk_rules', 'bk_assets', 'bk_lines', 'bk_entries', 'bk_vouchers',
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

-- 貸借の確かめ（移行 249）は、処理の終わりに、そのときのロールで動く。運営が体験版を終えると、運営のロールは帳簿の表を読めないため、
-- 帳簿のある会社を消せなかった。確かめは借方と貸方の合計だけなので、所有者の権限で動かす
alter function m2o_bk_balanced() security definer set search_path = pg_catalog, public;

-- 体験版に入れる見本の場面。運営が作成のときに選び、最初のログインで見本のデータを入れるときに読む
alter table ops.demo_guests add column if not exists books_scene text not null default 'mid';
alter table ops.demo_guests drop constraint if exists demo_guests_books_scene;
alter table ops.demo_guests add constraint demo_guests_books_scene check (books_scene in ('mid', 'start', 'year-end', 'return'));

create or replace function ops.set_demo_scene(p_id text, p_scene text) returns boolean
  language sql security definer set search_path = pg_catalog, ops as $$
  with u as (update ops.demo_guests set books_scene = p_scene where id = p_id and seeded_at is null and seeding_at is null and ended_at is null returning 1)
  select exists (select 1 from u);
$$;
revoke all on function ops.set_demo_scene(text, text) from public;
grant execute on function ops.set_demo_scene(text, text) to m2office_ops;

create or replace function m2o_demo_scene(p_tenant text) returns text
  language sql stable security definer set search_path = pg_catalog, ops as $$
  select books_scene from ops.demo_guests where tenant_id = p_tenant and deleted_at is null;
$$;
revoke all on function m2o_demo_scene(text) from public;
grant execute on function m2o_demo_scene(text) to m2office_app;
