-- AI の受付の段 1 の後半（受付の端末と声の受付）。仕様書 第56.4節・第56.7節・第56.11節〜第56.13節・第56.18節、ADR-0170
--
-- reception_devices: 受付の端末（1 社 5 台まで）。端末の鍵は SHA-256 のハッシュだけを持つ。
--   違う QR・受付の番号を 1 分に 10 回を超えて試した端末は、10 分止める（pass_* と locked_until）。
-- reception_device_presence: 端末がふだん動いている時間帯（30 分ごとの 48 の時間帯を 48 ビットで。日本時間の日。14 日で消す。サイネージと同じ決め方）。
-- reception_pairings: 登録を待つ番号（10 分で切れる。鍵を渡したら消す）。
-- reception_voice_days: 会社の、日ごとの声の受付の回数（1 日の上限。第56.18節）。
-- reception_checkins.device_id: 受けた端末。transcript: 聞き取った文と受付係の言葉（30 日で消す。Q-513）。
--
-- 巻き戻し: 前の版に戻しても動く（足した表と列は読まれない）。
--   消すなら alter table reception_checkins drop column transcript, drop column device_id;
--   drop table reception_voice_days, reception_pairings, reception_device_presence, reception_devices;

create table if not exists reception_devices (
  id                  text primary key,
  tenant_id           text not null references tenants(id) on delete cascade,
  name                text not null check (char_length(name) between 1 and 20),
  key_hash            text unique,
  status              text not null default 'active' check (status in ('active', 'removed')),
  last_seen_at        timestamptz,
  offline_notified_at timestamptz,
  pass_window_at      timestamptz,
  pass_failures       integer not null default 0,
  locked_until        timestamptz,
  registered_by       text not null,
  registered_at       timestamptz not null default now(),
  removed_at          timestamptz
);
create unique index if not exists reception_devices_name on reception_devices (tenant_id, name) where status = 'active';

create table if not exists reception_device_presence (
  tenant_id  text not null references tenants(id) on delete cascade,
  device_id  text not null references reception_devices(id) on delete cascade,
  day        date not null,
  slots      bigint not null default 0,
  primary key (device_id, day)
);

create table if not exists reception_pairings (
  id           text primary key,
  tenant_id    text not null references tenants(id) on delete cascade,
  code         text not null check (code ~ '^[0-9]{6}$'),
  secret_hash  text not null,
  expires_at   timestamptz not null,
  device_id    text references reception_devices(id) on delete cascade,
  created_at   timestamptz not null default now()
);
create index if not exists reception_pairings_code on reception_pairings (tenant_id, code);

create table if not exists reception_voice_days (
  tenant_id  text not null references tenants(id) on delete cascade,
  day        date not null,
  count      integer not null default 0,
  primary key (tenant_id, day)
);

alter table reception_checkins add column if not exists device_id text references reception_devices(id) on delete set null;
alter table reception_checkins add column if not exists transcript jsonb;

do $$
declare t text;
begin
  foreach t in array array['reception_devices', 'reception_device_presence', 'reception_pairings', 'reception_voice_days'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists tenant_isolation on %I', t);
    execute format('create policy tenant_isolation on %I using (tenant_id = m2o_current_tenant()) with check (tenant_id = m2o_current_tenant())', t);
  end loop;
end $$;
grant select, insert, update, delete on reception_devices, reception_device_presence, reception_pairings, reception_voice_days to m2office_app;
