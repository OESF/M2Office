-- 決算（仕様書 第58.18節、ADR-0181）。固定資産の台帳と、年度ごとの会社の答え。
--
-- bk_assets: 固定資産の台帳。償却費は保存せず、毎回もとの値から計算する（仕訳には入れた額が残る）。
-- bk_closings: 年度（終わりの月）ごとの、決算の項目への答え。仕訳そのものは bk_entries（source = 'closing'）にある。
--
-- 巻き戻し: 前の版に戻しても動く（足した表は読まれない）。消すなら drop table bk_closings, bk_assets;（**帳簿と同じく 10 年残すので、先に持ち出す**）

create table if not exists bk_assets (
  tenant_id          text not null references tenants(id) on delete cascade,
  id                 text not null,
  name               text not null check (char_length(name) between 1 and 80),
  kind               text not null check (kind in ('building', 'building-fixture', 'structure', 'machinery', 'vehicle', 'equipment', 'software', 'land')),
  account_id         text not null,
  entry_id           text,
  booked_account_id  text,
  acquired_on        date not null,
  service_on         date not null,
  cost               bigint not null check (cost > 0 and cost <= 100000000000),
  method             text not null check (method in ('straight', 'declining', 'lump3', 'special', 'expense', 'manual', 'none')),
  legal_years        integer check (legal_years between 2 and 100),
  life_years         integer check (life_years between 2 and 100),
  life_code          text not null default '' check (char_length(life_code) <= 40),
  used_months        integer check (used_months between 1 and 1200),
  opening_month      text check (opening_month ~ '^[0-9]{4}-[0-9]{2}$'),
  opening_book       bigint check (opening_book >= 0 and opening_book <= cost),
  manual             jsonb not null default '{}',
  disposal           jsonb,
  note               text not null default '' check (char_length(note) <= 300),
  created_by         text not null,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  primary key (tenant_id, id),
  foreign key (tenant_id, account_id) references bk_accounts(tenant_id, id),
  foreign key (tenant_id, entry_id) references bk_entries(tenant_id, id)
);

create table if not exists bk_closings (
  tenant_id   text not null references tenants(id) on delete cascade,
  year_to     text not null check (year_to ~ '^[0-9]{4}-[0-9]{2}$'),
  answers     jsonb not null default '{}',
  updated_by  text not null,
  updated_at  timestamptz not null default now(),
  primary key (tenant_id, year_to)
);

do $$
declare t text;
begin
  foreach t in array array['bk_assets', 'bk_closings'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists tenant_isolation on %I', t);
    execute format('create policy tenant_isolation on %I using (tenant_id = m2o_current_tenant()) with check (tenant_id = m2o_current_tenant())', t);
  end loop;
end $$;
grant select, insert, update, delete on bk_assets to m2office_app;
grant select, insert, update on bk_closings to m2office_app;
