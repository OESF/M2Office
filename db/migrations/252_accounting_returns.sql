-- 申告（仕様書 第58.19節、ADR-0182）。申告書に書く会社の情報と、年度ごとの申告の答え。
--
-- bk_filers: 申告書に書く会社の情報（税務署・利用者識別番号・代表者など）。e-Tax の暗証番号と署名の鍵は持たない。
-- bk_returns: 年度（終わりの月）と申告書の種類ごとの、会社の答えと、出した日と、出したときの欄の値。申告書そのものは保存せず、毎回帳簿から計算する。
-- bk_accounts・bk_lines・bk_rules の消費税の区分に、輸出などの免税の売上（export・sales-export）を足す。
--
-- 巻き戻し: 前の版に戻しても動く（足した表は読まれない）。輸出の区分の行があると、前の版の消費税の集計では「消費税に関わらない売上」と同じ扱いになる。
--   消すなら drop table bk_returns, bk_filers;（**申告の記録なので、先に持ち出す**）

create table if not exists bk_filers (
  tenant_id   text primary key references tenants(id) on delete cascade,
  profile     jsonb not null default '{}',
  updated_by  text not null,
  updated_at  timestamptz not null default now()
);

create table if not exists bk_returns (
  tenant_id   text not null references tenants(id) on delete cascade,
  year_to     text not null check (year_to ~ '^[0-9]{4}-[0-9]{2}$'),
  kind        text not null check (kind in ('consumption')),
  answers     jsonb not null default '{}',
  -- 期限の知らせを出した段（1 は 1 か月前、2 は 2 週間前）
  reminded    integer not null default 0,
  updated_by  text not null default '',
  updated_at  timestamptz not null default now(),
  primary key (tenant_id, year_to, kind)
);

alter table bk_accounts drop constraint if exists bk_accounts_tax_check;
alter table bk_accounts add constraint bk_accounts_tax_check check (tax in ('none', 'standard', 'food', 'news', 'exempt', 'export'));
alter table bk_lines drop constraint if exists bk_lines_tax_kind_check;
alter table bk_lines add constraint bk_lines_tax_kind_check check (tax_kind in ('none', 'sales', 'sales-exempt', 'sales-export', 'purchase'));
alter table bk_rules drop constraint if exists bk_rules_tax_default_check;
alter table bk_rules add constraint bk_rules_tax_default_check check (tax_default in ('none', 'standard', 'food', 'news', 'exempt', 'export'));

do $$
declare t text;
begin
  foreach t in array array['bk_filers', 'bk_returns'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists tenant_isolation on %I', t);
    execute format('create policy tenant_isolation on %I using (tenant_id = m2o_current_tenant()) with check (tenant_id = m2o_current_tenant())', t);
  end loop;
end $$;
grant select, insert, update on bk_filers, bk_returns to m2office_app;
