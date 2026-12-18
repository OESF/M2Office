-- 社員証の QR での出退勤。仕様書 第56.27節・第30.6.4節、ADR-0172
--
-- reception_devices.role: 受付の端末の役割（visitor 来客・attendance 出退勤・both 両方）。既定は来客。
-- att_punches.source: 受付の端末で社員証を見せた打刻（reception）を足す。terminal_id に受付の端末の ID を入れる。
-- hr_badges: 社員証の印（24 バイトの乱数）。SHA-256 のハッシュで引き、カードを出し直すために暗号にした値を持つ。
--   1 人に効く社員証は 1 つ（作り直すと前の社員証は revoked）。
-- hr_badge_voices: 受付係が打刻のときに話す声（24 kHz の WAV）。鍵は声の名前と文のハッシュ。従業員を消すと一緒に消える。
--
-- 巻き戻し: 前の版に戻しても動く（足した表と列は読まれない）。ただし source = 'reception' の打刻があると、前の版の制約に戻せない。
--   消すなら drop table hr_badge_voices, hr_badges; alter table reception_devices drop column role;

alter table reception_devices add column if not exists role text not null default 'visitor' check (role in ('visitor', 'attendance', 'both'));

alter table att_punches drop constraint if exists att_punches_source_check;
alter table att_punches add constraint att_punches_source_check check (source in ('screen', 'mobile', 'secretary', 'fix', 'import', 'terminal', 'reception'));

create table if not exists hr_badges (
  id          text primary key,
  tenant_id   text not null references tenants(id) on delete cascade,
  employee_id text not null references hr_employees(id) on delete cascade,
  token_hash  text not null unique,
  token_enc   text not null,
  status      text not null default 'active' check (status in ('active', 'revoked')),
  issued_by   text not null,
  issued_at   timestamptz not null default now(),
  revoked_by  text,
  revoked_at  timestamptz
);
create unique index if not exists hr_badges_active on hr_badges (tenant_id, employee_id) where status = 'active';

create table if not exists hr_badge_voices (
  tenant_id   text not null references tenants(id) on delete cascade,
  key         text not null,
  employee_id text references hr_employees(id) on delete cascade,
  wav         bytea not null,
  created_at  timestamptz not null default now(),
  primary key (tenant_id, key)
);

do $$
declare t text;
begin
  foreach t in array array['hr_badges', 'hr_badge_voices'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists tenant_isolation on %I', t);
    execute format('create policy tenant_isolation on %I using (tenant_id = m2o_current_tenant()) with check (tenant_id = m2o_current_tenant())', t);
  end loop;
end $$;
grant select, insert, update, delete on hr_badges, hr_badge_voices to m2office_app;
