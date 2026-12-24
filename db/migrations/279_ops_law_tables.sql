-- 給与の表を、マスター管理画面から入れる（仕様書 第59.12.5節・第59.12.11節、ADR-0198・ADR-0200、第 0.792.0 版）
--
-- ① 公式のファイルから作った表の案と、入れた表（ops.law_tables）、そのファイルの写し（ops.law_files）。会社のデータを含まない
-- ② 会社の側が、計算に使う表だけを読む関数（m2o_law_tables）。書くことはできない
-- ③ 取り下げるときに、その表で確定した給与のある会社の数を数え、人事区画の人に知らせる関数。会社の名前や額は返さない
--
-- 巻き戻し: 表と関数を足すだけなので、前の版に戻しても動く（前の版は本体の表だけを使う）。画面から入れた表で確定した給与が
--   あるときは、前の版に戻すと、その表の時期の給与を計算できない。消すなら、関数 3 つを落としてから表 2 つを落とす。

create table if not exists ops.law_files (
  sha256      text primary key check (sha256 ~ '^[0-9a-f]{64}$'),
  url         text not null,
  bytes       bytea not null,
  fetched_at  timestamptz not null default now()
);

create table if not exists ops.law_tables (
  id            text primary key,
  table_id      text not null check (table_id in ('withholding', 'bonus', 'health', 'care', 'child', 'employment')),
  effective_on  date not null,
  version       text not null,
  state         text not null default 'draft' check (state in ('draft', 'waiting', 'active', 'withdrawn')),
  -- 出どころを除いた表の中身。読めなかった案は null
  value         jsonb,
  value_hash    text not null default '',
  source        text not null,
  -- 公式のファイルの名前・住所・指紋・大きさ
  files         jsonb not null default '[]'::jsonb,
  checks        jsonb not null default '[]'::jsonb,
  -- 前の版との違い（変わった数と、大きいものから並べた行）
  diff          jsonb not null default '{}'::jsonb,
  -- 運営者が 1 つずつ見比べる数（公式のファイルが 1 つだけのとき）
  eyes          jsonb not null default '[]'::jsonb,
  error         text not null default '',
  -- 何と照らし合わせたか（照らし合わせ済みの記録。給与の明細の根拠に出る）
  how           text not null default '',
  built_at      timestamptz not null default now(),
  entered_by    text not null default '',
  entered_id    text not null default '',
  entered_at    timestamptz,
  confirmed_by  text not null default '',
  confirmed_at  timestamptz,
  withdrawn_by  text not null default '',
  withdrawn_at  timestamptz,
  note          text not null default '',
  -- 入れた表には必ず中身がある
  check (state = 'draft' or value is not null)
);
-- 同じ表の同じ版は、取り下げたものを除いて 1 つだけ
create unique index if not exists law_tables_live_idx on ops.law_tables (table_id, effective_on) where state <> 'withdrawn';
grant select, insert, update, delete on ops.law_files, ops.law_tables to m2office_ops;

-- 会社の側が読む口。計算に使っている表だけを返す
create or replace function m2o_law_tables()
  returns table (table_id text, effective_on text, version text, value jsonb, source text, checked_on text, how text)
  language sql stable security definer set search_path = pg_catalog, ops as $$
  select table_id, effective_on::text, version, value, source, (coalesce(confirmed_at, entered_at) at time zone 'Asia/Tokyo')::date::text, how
    from ops.law_tables where state = 'active' order by effective_on, table_id;
$$;
revoke all on function m2o_law_tables() from public;
grant execute on function m2o_law_tables() to m2office_app, m2office_ops;

-- その版の表で確定した給与の回がある会社の数（取り下げる前に見せる）
create or replace function ops.law_table_usage(p_version text)
  returns integer
  language sql stable security definer set search_path = pg_catalog, public as $$
  select count(distinct tenant_id)::integer from pay_runs where status in ('confirmed', 'paid') and law ? p_version;
$$;
revoke all on function ops.law_table_usage(text) from public;
grant execute on function ops.law_table_usage(text) to m2office_ops;

-- 取り下げたことを、その表で確定した給与のある会社の、人事区画の人に知らせる
create or replace function ops.law_table_notice(p_version text, p_title text, p_body text)
  returns integer
  language plpgsql security definer set search_path = pg_catalog, public as $$
declare n integer;
begin
  insert into notifications (id, tenant_id, user_id, kind, title, body, created_at)
    select gen_random_uuid()::text, u.tenant_id, u.id, 'attendance', p_title, p_body, now()
      from users u
     where u.status = 'active'
       and exists (select 1 from compartments c join compartment_members m on m.compartment_id = c.id
                    where c.tenant_id = u.tenant_id and c.name = 'hr' and m.user_id = u.id)
       and exists (select 1 from pay_runs r where r.tenant_id = u.tenant_id and r.status in ('confirmed', 'paid') and r.law ? p_version);
  get diagnostics n = row_count;
  return n;
end;
$$;
revoke all on function ops.law_table_notice(text, text, text) from public;
grant execute on function ops.law_table_notice(text, text, text) to m2office_ops;
