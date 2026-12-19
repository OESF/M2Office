-- 在庫の品目に、税率の数ではなく消費税の区分を持つ（仕様書 第15.1.1.2節・第29.6.1節。第 0.732.0 版。Q-555）
--
-- 税率は、法令の表（ops.tax_rates。無ければ同梱の表）と今日の日付から引く。食料品の税率が変わる日に、品目を直さなくてよいようにするため。
-- いままで 8% だった品目は「軽減（飲食料品）」にする（新聞の定期購読は、画面で選び直す）。
-- 巻き戻し: 前の版は tax_rate を読む。tax_rate の列は残し、保存のたびに 10（標準）か 8（軽減）を入れているので、そのまま前の版に戻せる。
alter table inventory_items add column if not exists tax_category text not null default 'standard';
update inventory_items set tax_category = 'food' where tax_rate = 8 and tax_category = 'standard';
do $$ begin
  alter table inventory_items add constraint inventory_items_tax_category_check check (tax_category in ('standard', 'food', 'news'));
exception when duplicate_object then null; end $$;
