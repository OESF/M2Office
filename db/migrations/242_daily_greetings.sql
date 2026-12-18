-- 受付係のその日の一声。仕様書 第56.28節、ADR-0173
--
-- hr_daily_greetings: 会社ごと・日ごとに、AI が作った一声（場面 → 文の並び）。日付は日本の時刻で朝 4 時に切り替える。
-- hr_badge_voices.day: その日の一声の声に日付を付ける（前の日までの声は消す）。名前の声と決まった声は null。
--
-- 巻き戻し: 前の版に戻しても動く（足した表と列は読まれない）。
--   消すなら drop table hr_daily_greetings; alter table hr_badge_voices drop column day;

alter table hr_badge_voices add column if not exists day date;

create table if not exists hr_daily_greetings (
  tenant_id text not null references tenants(id) on delete cascade,
  day date not null,
  lines jsonb not null,
  made_at timestamptz not null default now(),
  primary key (tenant_id, day)
);

alter table hr_daily_greetings enable row level security;
drop policy if exists tenant_isolation on hr_daily_greetings;
create policy tenant_isolation on hr_daily_greetings using (tenant_id = m2o_current_tenant()) with check (tenant_id = m2o_current_tenant());
grant select, insert, update, delete on hr_daily_greetings to m2office_app;
