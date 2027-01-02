-- サイネージに、PDF と Google スライドをそのまま流す（仕様書 第31.19.3節、ADR-0244）。
--
-- 1. signage_asset_sets: 1 つのファイルから入れた画像のまとまり。中身のファイルは持たない（PDF はブラウザでページの画像にする）
-- 2. signage_assets.set_id・page: どのまとまりの何ページ目か。ふつうの素材は null
-- 3. 素材の中身（sha256）の一意をやめる。1 つの PDF に同じページが 2 枚あることがあるため。
--    ふつうの素材の「同じ中身なら前の素材を返す」は、処理の側で続ける
--
-- 巻き戻し: 前の版に戻しても動く（ページの画像が、1 枚ずつの素材として見える）

create table if not exists signage_asset_sets (
  id             text primary key,
  tenant_id      text not null references tenants(id) on delete cascade,
  kind           text not null check (kind in ('pdf', 'slides')),
  name           text not null check (char_length(name) between 1 and 60),
  google_file_id text,
  created_by     text not null,
  created_at     timestamptz not null default now(),
  updated_by     text,
  updated_at     timestamptz not null default now(),
  check ((kind = 'slides') = (google_file_id is not null))
);
create index if not exists signage_asset_sets_tenant on signage_asset_sets (tenant_id);

alter table signage_asset_sets enable row level security;
drop policy if exists tenant_isolation on signage_asset_sets;
create policy tenant_isolation on signage_asset_sets using (tenant_id = m2o_current_tenant()) with check (tenant_id = m2o_current_tenant());
grant select, insert, update, delete on signage_asset_sets to m2office_app;

alter table signage_assets add column if not exists set_id text references signage_asset_sets(id) on delete cascade;
alter table signage_assets add column if not exists page integer;
alter table signage_assets drop constraint if exists signage_assets_page_check;
alter table signage_assets add constraint signage_assets_page_check check ((set_id is null) = (page is null) and (page is null or page between 1 and 100));
create unique index if not exists signage_assets_set_page on signage_assets (set_id, page) where set_id is not null;

alter table signage_assets drop constraint if exists signage_assets_tenant_id_sha256_key;
create index if not exists signage_assets_sha on signage_assets (tenant_id, sha256);
