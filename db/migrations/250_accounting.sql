-- 「帳簿づけ」を「会計」に改める（仕様書 第58章、ADR-0179）。
--
-- tenant_settings.bookkeeping を accounting に改名し、知らせの種類をそろえる。
-- 仕訳のもとの「tax-adviser」（税理士の決算の仕訳）を、会社が自分で行う「closing」（決算の仕訳）に改める。
--
-- 巻き戻し: 移行 249 と 250 は同じリリースで初めて配るので、前の版（v0.58.1）に戻しても動く（足した表と列は読まれない）。
--   249 の形に戻すなら、列の名前と、仕訳のもとの値・検査を逆に変える。

do $$
begin
  if exists (select 1 from information_schema.columns where table_schema = current_schema() and table_name = 'tenant_settings' and column_name = 'bookkeeping') then
    if exists (select 1 from information_schema.columns where table_schema = current_schema() and table_name = 'tenant_settings' and column_name = 'accounting') then
      update tenant_settings set accounting = coalesce(accounting, bookkeeping);
      alter table tenant_settings drop column bookkeeping;
    else
      alter table tenant_settings rename column bookkeeping to accounting;
    end if;
  end if;
end $$;

update notifications set kind = 'accounting' where kind = 'bookkeeping';

alter table bk_entries drop constraint if exists bk_entries_source_check;
update bk_entries set source = 'closing' where source = 'tax-adviser';
-- 移行 262 で 'share' を足して付け直す。毎回すべて流すので、ここでは今ある行を確かめない
alter table bk_entries add constraint bk_entries_source_check check (source in ('opening', 'invoice', 'expense', 'payroll', 'bank', 'voucher', 'manual', 'closing')) not valid;
