-- 画像と動画の作成（内蔵の拡張。仕様書 第64章）の表と、会社の設定の列。サイネージの素材に「AI で作った」印の列を足す
--
-- 絵の中身とできあがりの画像はファイルの置き場（キー `media-part-<部品の ID>`・`media-<版の ID>-<向き>`・`media-<版の ID>-<向き>-s`）に置き、表には持たない。
-- 巻き戻し: 足した表と列は前の版が読まないので、そのままでも動く。消すなら 3 つの表と、tenant_settings.media_studio・signage_assets.ai_made を落とす。

alter table tenant_settings add column if not exists media_studio jsonb;
alter table signage_assets add column if not exists ai_made boolean not null default false;

create table if not exists media_works (
  id                  text primary key,
  tenant_id           text not null references tenants(id) on delete cascade,
  kind                text not null default 'image' check (kind in ('image')),
  title               text not null,
  request             text not null default '',
  current_version_id  text not null,
  sent                jsonb not null default '[]',
  created_by          text not null,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);
create index if not exists media_works_tenant on media_works (tenant_id, updated_at desc);

create table if not exists media_versions (
  id           text primary key,
  tenant_id    text not null references tenants(id) on delete cascade,
  work_id      text not null references media_works(id) on delete cascade,
  no           integer not null,
  body         jsonb not null,
  parts        jsonb not null default '{}',
  scene        text not null default '',
  instruction  text not null default '',
  cost_jpy     numeric not null default 0,
  created_by   text not null,
  created_at   timestamptz not null default now(),
  unique (work_id, no)
);
create index if not exists media_versions_work on media_versions (tenant_id, work_id, no);

-- 描いた絵と、渡された写真。描けなかった回も ok = false で残し、月の上限に数える
create table if not exists media_parts (
  id            text primary key,
  tenant_id     text not null references tenants(id) on delete cascade,
  kind          text not null check (kind in ('image', 'photo')),
  prompt_key    text not null default '',
  mime          text not null default '',
  ok            boolean not null default true,
  created_at    timestamptz not null default now(),
  last_used_at  timestamptz not null default now()
);
create index if not exists media_parts_month on media_parts (tenant_id, kind, created_at);
create index if not exists media_parts_used on media_parts (tenant_id, last_used_at);

alter table media_works enable row level security;
drop policy if exists tenant_isolation on media_works;
create policy tenant_isolation on media_works
  using (tenant_id = m2o_current_tenant()) with check (tenant_id = m2o_current_tenant());
grant select, insert, update, delete on media_works to m2office_app;

alter table media_versions enable row level security;
drop policy if exists tenant_isolation on media_versions;
create policy tenant_isolation on media_versions
  using (tenant_id = m2o_current_tenant()) with check (tenant_id = m2o_current_tenant());
grant select, insert, update, delete on media_versions to m2office_app;

alter table media_parts enable row level security;
drop policy if exists tenant_isolation on media_parts;
create policy tenant_isolation on media_parts
  using (tenant_id = m2o_current_tenant()) with check (tenant_id = m2o_current_tenant());
grant select, insert, update, delete on media_parts to m2office_app;
