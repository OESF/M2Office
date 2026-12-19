-- 経費の精算（内蔵の拡張。仕様書 第57章、第 0.724.0 版で確定、Q-528〜Q-535、ADR-0175）。段 1。
--
-- tenant_settings.expenses: 会社の設定（入り切り・経費の担当・費目と勘定科目・貸方の科目・少額特例・車の 1 km の額）。
-- exp_items: 経費 1 件。立て替えた人はアカウントを持つ人（user）か、人事の台帳の人（employee）。台帳への外部キーは張らない
--   （人事区画のデータと切り離し、台帳から消しても経費の記録を残すため。名前は入れたときのものを写す）。
-- exp_receipts: 領収書のファイルの目録（中身は会社のファイルの置き場）。撮り直しても前の行を残す（replaced_at）。
-- exp_events: 操作の記録。アプリには足すことと読むことだけを許す（直せない・消せない）。
-- exp_phones: アカウントの無い人のスマホの登録。QR の印と鍵はハッシュだけを持つ。
--
-- 巻き戻し: 前の版に戻しても動く（足した表と列は読まれない）。
--   消すなら drop table exp_events; drop table exp_receipts; drop table exp_items; drop table exp_phones; alter table tenant_settings drop column expenses;

alter table tenant_settings add column if not exists expenses jsonb;

create table if not exists exp_items (
  id              text primary key,
  tenant_id       text not null references tenants(id) on delete cascade,
  person_kind     text not null check (person_kind in ('user', 'employee')),
  person_id       text not null,
  person_name     text not null check (char_length(person_name) <= 100),
  entered_kind    text not null check (entered_kind in ('user', 'self')),
  entered_by      text not null,
  entered_name    text not null default '' check (char_length(entered_name) <= 100),
  spent_on        date,
  category_id     text not null check (char_length(category_id) <= 40),
  amount          integer check (amount <> 0 and amount between -10000000 and 10000000),
  payee           text not null default '' check (char_length(payee) <= 80),
  note            text not null default '' check (char_length(note) <= 200),
  attendees       text not null default '' check (char_length(attendees) <= 100),
  invoice_number  text not null default '' check (invoice_number = '' or invoice_number ~ '^T[0-9]{13}$'),
  tax_lines       jsonb not null default '[]',
  route           jsonb,
  -- 同じ区間を探す鍵（起点と終点を決まった形にしたもの。向きは問わない）
  route_key       text,
  amount_source   text not null check (amount_source in ('provider', 'history', 'ai', 'manual', 'receipt', 'distance')),
  source_note     text not null default '' check (char_length(source_note) <= 400),
  status          text not null default 'draft' check (status in ('draft', 'submitted', 'returned', 'confirmed', 'paid', 'withdrawn')),
  return_reason   text not null default '' check (char_length(return_reason) <= 200),
  flags           text[] not null default '{}',
  submitted_at    timestamptz,
  confirmed_at    timestamptz,
  confirmed_by    text,
  paid_at         timestamptz,
  exported_at     timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  -- 出したものには日付と額が要る
  check (status in ('draft', 'returned', 'withdrawn') or (spent_on is not null and amount is not null))
);
create index if not exists exp_items_person on exp_items (tenant_id, person_kind, person_id, created_at desc);
create index if not exists exp_items_entered on exp_items (tenant_id, entered_by, created_at desc) where entered_kind = 'user';
create index if not exists exp_items_status on exp_items (tenant_id, status, spent_on);
create index if not exists exp_items_route on exp_items (tenant_id, route_key, spent_on desc) where route_key is not null;

create table if not exists exp_receipts (
  id           text primary key,
  tenant_id    text not null references tenants(id) on delete cascade,
  item_id      text not null references exp_items(id) on delete cascade,
  kind         text not null check (kind in ('png', 'jpeg', 'webp', 'pdf')),
  bytes        integer not null check (bytes > 0),
  sha256       text not null,
  read_amount  integer,
  uploaded_by  text not null,
  uploaded_at  timestamptz not null default now(),
  replaced_at  timestamptz
);
create index if not exists exp_receipts_item on exp_receipts (tenant_id, item_id);
create unique index if not exists exp_receipts_current on exp_receipts (tenant_id, item_id) where replaced_at is null;
create index if not exists exp_receipts_sha on exp_receipts (tenant_id, sha256);

create table if not exists exp_events (
  id          bigint generated always as identity primary key,
  tenant_id   text not null references tenants(id) on delete cascade,
  item_id     text not null references exp_items(id) on delete cascade,
  action      text not null check (char_length(action) <= 40),
  actor_kind  text not null check (actor_kind in ('user', 'self', 'system')),
  actor_id    text not null,
  detail      jsonb not null default '{}',
  at          timestamptz not null default now()
);
create index if not exists exp_events_item on exp_events (tenant_id, item_id, id);

create table if not exists exp_phones (
  id              text primary key,
  tenant_id       text not null references tenants(id) on delete cascade,
  employee_id     text not null,
  invite_hash     text unique,
  invite_expires  timestamptz,
  key_hash        text unique,
  issued_by       text not null,
  issued_at       timestamptz not null default now(),
  registered_at   timestamptz,
  last_used_at    timestamptz,
  revoked_at      timestamptz
);
create index if not exists exp_phones_employee on exp_phones (tenant_id, employee_id, issued_at desc);

do $$
declare t text;
begin
  foreach t in array array['exp_items', 'exp_receipts', 'exp_events', 'exp_phones'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists tenant_isolation on %I', t);
    execute format('create policy tenant_isolation on %I using (tenant_id = m2o_current_tenant()) with check (tenant_id = m2o_current_tenant())', t);
  end loop;
end $$;
grant select, insert, update, delete on exp_items to m2office_app;
grant select, insert, update on exp_receipts to m2office_app;
grant select, insert, update, delete on exp_phones to m2office_app;
grant select, insert on exp_events to m2office_app;
