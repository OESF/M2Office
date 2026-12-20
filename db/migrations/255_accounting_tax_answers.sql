-- 会計の「税の質問への答え」（仕様書 第58.22節、ADR-0186）。
--
-- bk_tax_answers: 会社ごとの、質問・会社が答えた事実・答え・根拠。処理のわけの記録として、帳簿と同じ年数残す（アプリに delete を許さない）。
--   答え終わったもの（open = false）は直せない。聞き直すと新しい行になる。
-- tax_pages: 読んだ国税庁のページの控え。公開のページだけで、会社の情報を入れないので、会社の ID を持たない。7 日で読み直す。
--
-- 巻き戻し: 前の版に戻しても動く（足した表は読まれない）。消すなら drop table bk_tax_answers, tax_pages;（答えは先に持ち出す）

create table if not exists bk_tax_answers (
  tenant_id   text not null references tenants(id) on delete cascade,
  id          text not null,
  question    text not null check (char_length(question) between 1 and 1000),
  data        jsonb not null,
  entry_id    text,
  open        boolean not null,
  asked_by    text not null,
  asked_at    timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  primary key (tenant_id, id)
);
create index if not exists bk_tax_answers_at on bk_tax_answers (tenant_id, asked_at desc);

alter table bk_tax_answers enable row level security;
drop policy if exists tenant_isolation on bk_tax_answers;
create policy tenant_isolation on bk_tax_answers using (tenant_id = m2o_current_tenant()) with check (tenant_id = m2o_current_tenant());
grant select, insert, update on bk_tax_answers to m2office_app;

create table if not exists tax_pages (
  url      text primary key check (url like 'https://www.nta.go.jp/%'),
  data     jsonb not null,
  read_at  timestamptz not null default now()
);
grant select, insert, update on tax_pages to m2office_app;
