-- 帳簿づけ（内蔵の拡張。仕様書 第58章、ADR-0177）。段 1。
--
-- tenant_settings.bookkeeping: 会社の設定（入り切り・経理の担当・見るだけの人・付け始める月・消費税の扱い・給与をつなぐか）。
-- bk_accounts: 科目。bk_entries・bk_lines: 仕訳と行。bk_bank_accounts・bk_bank_files・bk_bank_rows: 銀行とカードの口座・入れたファイル・明細の行。
-- bk_vouchers: 受け取った請求書と領収書（中身は会社のファイルの置き場）。bk_rules: 相手の言葉と科目の覚え。bk_periods: 締めた月。
-- bk_events: 操作の記録。アプリには足すことと読むことだけを許す。bk_advice: 今月の読み。bk_notes: 相談で聞いた会社の事情。bk_state: 通し番号と、取り込みの様子。
--
-- データベースで守ること（画面や処理の誤りがあっても崩れないように）:
--   1. 借方と貸方の合計が合わない仕訳は、処理の終わりに止める（m2o_bk_balanced）
--   2. 締めた月の仕訳は、足せない・直せない・取り消せない。開いている月に直しの仕訳を足す（m2o_bk_guard）
--   3. 仕訳は消せない（取り消しの印を付ける。アプリに delete を許さない）
--
-- 巻き戻し: 前の版に戻しても動く（足した表と列は読まれない）。
--   消すなら drop table bk_state, bk_notes, bk_advice, bk_events, bk_periods, bk_rules, bk_lines, bk_bank_rows, bk_bank_files, bk_entries, bk_vouchers, bk_bank_accounts, bk_accounts;
--   drop function m2o_bk_balanced(), m2o_bk_guard(); alter table tenant_settings drop column bookkeeping;
--   **帳簿は 10 年残す決まりがあるので、消す前に必ず持ち出す。**

alter table tenant_settings add column if not exists bookkeeping jsonb;

create table if not exists bk_accounts (
  tenant_id  text not null references tenants(id) on delete cascade,
  id         text not null check (char_length(id) between 1 and 60),
  name       text not null check (char_length(name) between 1 and 40),
  section    text not null check (section in ('current-asset', 'fixed-asset', 'current-liability', 'fixed-liability', 'equity', 'sales', 'cogs', 'sga',
                                               'other-income', 'other-expense', 'special-income', 'special-loss', 'corporate-tax')),
  role       text,
  tax        text not null default 'none' check (tax in ('none', 'standard', 'food', 'news', 'exempt')),
  variable   boolean not null default false,
  active     boolean not null default true,
  sort       integer not null default 0,
  primary key (tenant_id, id)
);
create unique index if not exists bk_accounts_role on bk_accounts (tenant_id, role) where role is not null;
create unique index if not exists bk_accounts_name on bk_accounts (tenant_id, name);

create table if not exists bk_vouchers (
  tenant_id       text not null references tenants(id) on delete cascade,
  id              text not null,
  kind            text not null check (kind in ('png', 'jpeg', 'webp', 'pdf')),
  bytes           integer not null check (bytes > 0),
  sha256          text not null,
  name            text not null default '' check (char_length(name) <= 200),
  issued_on       date,
  party           text not null default '' check (char_length(party) <= 80),
  amount          bigint,
  tax_lines       jsonb not null default '[]',
  invoice_number  text not null default '' check (invoice_number = '' or invoice_number ~ '^T[0-9]{13}$'),
  note            text not null default '' check (char_length(note) <= 400),
  uploaded_by     text not null,
  uploaded_at     timestamptz not null default now(),
  primary key (tenant_id, id)
);
create index if not exists bk_vouchers_sha on bk_vouchers (tenant_id, sha256);

create table if not exists bk_entries (
  tenant_id    text not null references tenants(id) on delete cascade,
  id           text not null,
  no           integer not null,
  entry_on     date not null,
  party        text not null default '' check (char_length(party) <= 80),
  memo         text not null default '' check (char_length(memo) <= 200),
  source       text not null check (source in ('opening', 'invoice', 'expense', 'payroll', 'bank', 'voucher', 'manual', 'tax-adviser')),
  source_id    text not null default '',
  decided      text not null check (decided in ('record', 'rule', 'ai', 'user', 'unknown')),
  reason       text not null default '' check (char_length(reason) <= 200),
  adjusting    boolean not null default false,
  voucher_id   text,
  reviewed_at  timestamptz,
  reviewed_by  text,
  voided_at    timestamptz,
  created_by   text not null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  primary key (tenant_id, id),
  foreign key (tenant_id, voucher_id) references bk_vouchers(tenant_id, id)
);
create unique index if not exists bk_entries_no on bk_entries (tenant_id, no);
create index if not exists bk_entries_on on bk_entries (tenant_id, entry_on, no);
-- 同じ記録から 2 度仕訳を作らない（取り消したものは除く）
create unique index if not exists bk_entries_source on bk_entries (tenant_id, source, source_id) where source_id <> '' and voided_at is null;

create table if not exists bk_lines (
  tenant_id    text not null references tenants(id) on delete cascade,
  entry_id     text not null,
  seq          integer not null,
  side         text not null check (side in ('debit', 'credit')),
  account_id   text not null,
  amount       bigint not null check (amount > 0 and amount <= 100000000000),
  tax_kind     text not null default 'none' check (tax_kind in ('none', 'sales', 'sales-exempt', 'purchase')),
  tax_rate     numeric(5,2) not null default 0,
  tax_deduct   integer not null default 0 check (tax_deduct between 0 and 100),
  tax_verified boolean not null default true,
  tax_amount   bigint not null default 0 check (tax_amount >= 0 and tax_amount <= amount),
  ref          text not null default '' check (char_length(ref) <= 120),
  primary key (tenant_id, entry_id, seq),
  foreign key (tenant_id, entry_id) references bk_entries(tenant_id, id) on delete cascade,
  foreign key (tenant_id, account_id) references bk_accounts(tenant_id, id)
);
create index if not exists bk_lines_account on bk_lines (tenant_id, account_id);
create index if not exists bk_lines_ref on bk_lines (tenant_id, ref) where ref <> '';

create table if not exists bk_bank_accounts (
  tenant_id   text not null references tenants(id) on delete cascade,
  id          text not null,
  kind        text not null check (kind in ('bank', 'card')),
  name        text not null check (char_length(name) between 1 and 30),
  last4       text not null default '' check (last4 ~ '^[0-9]{0,4}$'),
  account_id  text not null,
  layout      jsonb,
  created_at  timestamptz not null default now(),
  primary key (tenant_id, id),
  foreign key (tenant_id, account_id) references bk_accounts(tenant_id, id)
);
create unique index if not exists bk_bank_accounts_account on bk_bank_accounts (tenant_id, account_id);

create table if not exists bk_bank_files (
  tenant_id        text not null references tenants(id) on delete cascade,
  id               text not null,
  bank_account_id  text not null,
  name             text not null default '' check (char_length(name) <= 200),
  sha256           text not null,
  first_on         date not null,
  last_on          date not null,
  row_count        integer not null,
  imported_by      text not null,
  imported_at      timestamptz not null default now(),
  primary key (tenant_id, id),
  foreign key (tenant_id, bank_account_id) references bk_bank_accounts(tenant_id, id)
);

create table if not exists bk_bank_rows (
  tenant_id        text not null references tenants(id) on delete cascade,
  id               text not null,
  bank_account_id  text not null,
  file_id          text not null,
  row_on           date not null,
  ord              bigint not null,
  description      text not null default '' check (char_length(description) <= 200),
  amount           bigint not null check (amount <> 0),
  balance          bigint,
  row_key          text not null,
  entry_id         text,
  primary key (tenant_id, id),
  foreign key (tenant_id, bank_account_id) references bk_bank_accounts(tenant_id, id),
  foreign key (tenant_id, file_id) references bk_bank_files(tenant_id, id),
  foreign key (tenant_id, entry_id) references bk_entries(tenant_id, id)
);
create unique index if not exists bk_bank_rows_key on bk_bank_rows (tenant_id, bank_account_id, row_key);
create index if not exists bk_bank_rows_on on bk_bank_rows (tenant_id, bank_account_id, row_on, ord);
create index if not exists bk_bank_rows_entry on bk_bank_rows (tenant_id, entry_id);

create table if not exists bk_rules (
  tenant_id    text not null references tenants(id) on delete cascade,
  id           text not null,
  key          text not null check (char_length(key) between 1 and 120),
  direction    text not null check (direction in ('in', 'out')),
  account_id   text not null,
  party        text not null default '' check (char_length(party) <= 80),
  tax_default  text not null default 'none' check (tax_default in ('none', 'standard', 'food', 'news', 'exempt')),
  qualified    boolean,
  updated_by   text not null,
  updated_at   timestamptz not null default now(),
  primary key (tenant_id, id),
  foreign key (tenant_id, account_id) references bk_accounts(tenant_id, id)
);
create unique index if not exists bk_rules_key on bk_rules (tenant_id, key, direction);

create table if not exists bk_periods (
  tenant_id  text not null references tenants(id) on delete cascade,
  month      text not null check (month ~ '^[0-9]{4}-[0-9]{2}$'),
  status     text not null check (status in ('closed', 'locked')),
  closed_by  text not null,
  closed_at  timestamptz not null default now(),
  primary key (tenant_id, month)
);

create table if not exists bk_events (
  id         bigint generated always as identity primary key,
  tenant_id  text not null references tenants(id) on delete cascade,
  entry_id   text not null default '',
  action     text not null check (char_length(action) <= 40),
  actor_id   text not null,
  detail     jsonb not null default '{}',
  at         timestamptz not null default now()
);
create index if not exists bk_events_entry on bk_events (tenant_id, entry_id, id);

create table if not exists bk_advice (
  tenant_id  text not null references tenants(id) on delete cascade,
  month      text not null check (month ~ '^[0-9]{4}-[0-9]{2}$'),
  data       jsonb not null,
  made_at    timestamptz not null default now(),
  primary key (tenant_id, month)
);

create table if not exists bk_notes (
  tenant_id   text not null references tenants(id) on delete cascade,
  id          text not null,
  text        text not null check (char_length(text) between 1 and 300),
  created_by  text not null,
  created_at  timestamptz not null default now(),
  primary key (tenant_id, id)
);

create table if not exists bk_state (
  tenant_id    text primary key references tenants(id) on delete cascade,
  last_no      integer not null default 0,
  synced_at    timestamptz,
  sync_error   text not null default '',
  archived_at  timestamptz,
  reminded     text not null default ''
);

-- 締めた月を守る。月ごとの印（advisory lock）で、締めと仕訳の書き込みが同時に進まないようにする。
create or replace function m2o_bk_guard() returns trigger language plpgsql as $$
declare
  t text; e bk_entries; m text; st text; months text[];
begin
  if current_user <> 'm2office_app' then
    return coalesce(new, old);
  end if;
  if tg_table_name = 'bk_lines' then
    t := coalesce(new.tenant_id, old.tenant_id);
    select * into e from bk_entries where tenant_id = t and id = coalesce(new.entry_id, old.entry_id);
    if not found then return coalesce(new, old); end if;
    months := array[to_char(e.entry_on, 'YYYY-MM')];
  else
    e := coalesce(new, old);
    t := e.tenant_id;
    months := array[to_char(e.entry_on, 'YYYY-MM')];
    -- 証憑を付けること・見た印を付けることは、締めた後でもできる
    if tg_op = 'UPDATE' and (old.entry_on, old.party, old.memo, old.source, old.source_id, old.adjusting, old.no, old.voided_at is null)
        is not distinct from (new.entry_on, new.party, new.memo, new.source, new.source_id, new.adjusting, new.no, new.voided_at is null) then
      return new;
    end if;
    -- 日付を動かすときは、動かす前の月も確かめる（行の表には entry_on が無いので、ここで読む）
    if tg_op = 'UPDATE' then months := months || to_char(old.entry_on, 'YYYY-MM'); end if;
  end if;
  foreach m in array months loop
    perform pg_advisory_xact_lock_shared(hashtextextended(t || ':bk:' || m, 0));
    select status into st from bk_periods where tenant_id = t and month = m;
    if st = 'locked' or (st = 'closed' and not e.adjusting) then
      raise exception 'm2o_bk_closed:%', m using errcode = 'check_violation';
    end if;
  end loop;
  if e.source = 'opening' and exists (select 1 from bk_periods where tenant_id = t) then
    raise exception 'm2o_bk_closed:opening' using errcode = 'check_violation';
  end if;
  return coalesce(new, old);
end $$;

-- 借方と貸方が合うことを、処理の終わりに確かめる（行を 1 つずつ入れられるよう、遅らせて見る）。
create or replace function m2o_bk_balanced() returns trigger language plpgsql as $$
declare
  t text := coalesce(new.tenant_id, old.tenant_id); i text; d bigint; c bigint; n integer;
begin
  -- 表ごとに列が違うので、式の中で分けずに文で分ける
  if tg_table_name = 'bk_entries' then i := coalesce(new.id, old.id); else i := coalesce(new.entry_id, old.entry_id); end if;
  if not exists (select 1 from bk_entries where tenant_id = t and id = i) then return null; end if;
  select coalesce(sum(amount) filter (where side = 'debit'), 0), coalesce(sum(amount) filter (where side = 'credit'), 0), count(*)
    into d, c, n from bk_lines where tenant_id = t and entry_id = i;
  if d <> c or n < 2 then
    raise exception 'm2o_bk_unbalanced:% debit=% credit=%', i, d, c using errcode = 'check_violation';
  end if;
  return null;
end $$;

drop trigger if exists bk_entries_guard on bk_entries;
create trigger bk_entries_guard before insert or update or delete on bk_entries for each row execute function m2o_bk_guard();
drop trigger if exists bk_lines_guard on bk_lines;
create trigger bk_lines_guard before insert or update or delete on bk_lines for each row execute function m2o_bk_guard();
drop trigger if exists bk_entries_balanced on bk_entries;
create constraint trigger bk_entries_balanced after insert on bk_entries deferrable initially deferred for each row execute function m2o_bk_balanced();
drop trigger if exists bk_lines_balanced on bk_lines;
create constraint trigger bk_lines_balanced after insert or update or delete on bk_lines deferrable initially deferred for each row execute function m2o_bk_balanced();

do $$
declare t text;
begin
  foreach t in array array['bk_accounts', 'bk_vouchers', 'bk_entries', 'bk_lines', 'bk_bank_accounts', 'bk_bank_files', 'bk_bank_rows', 'bk_rules', 'bk_periods', 'bk_events', 'bk_advice', 'bk_notes', 'bk_state'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists tenant_isolation on %I', t);
    execute format('create policy tenant_isolation on %I using (tenant_id = m2o_current_tenant()) with check (tenant_id = m2o_current_tenant())', t);
  end loop;
end $$;
grant select, insert, update on bk_accounts, bk_vouchers, bk_entries, bk_bank_accounts, bk_bank_rows, bk_state, bk_advice to m2office_app;
grant select, insert, delete on bk_lines to m2office_app;
grant select, insert on bk_bank_files, bk_events to m2office_app;
grant select, insert, update, delete on bk_rules, bk_periods, bk_notes to m2office_app;
