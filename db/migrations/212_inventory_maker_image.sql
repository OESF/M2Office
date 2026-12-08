-- 在庫の品目のメーカーと画像（仕様書 第29.6.4節、Q-389）と、区分の「備品」（第29.6.1節）
--
-- メーカーは品目に 1 つ持つ文字（任意）。画像は既にある photo_file_id に、品目の画像の ID（置き場の inventory-image-<ID>）を入れる。
-- 巻き戻し: 前の版は maker を読まないため、列を残したままでも動く。消すなら alter table inventory_items drop column maker。
-- 区分の「備品」は前の版では「その他」と出る。決まりを戻すなら、先に備品の品目を other にしてから移行 147 の決まりを付け直す。

alter table inventory_items add column if not exists maker text not null default '';

-- 区分に「備品」を足す（第29.6.1節。第 0.610.0 版）。移行 147 の決まりを置き換える（毎回当て直しても同じ形になる）
alter table inventory_items drop constraint if exists inventory_items_kind_check;
alter table inventory_items add constraint inventory_items_kind_check check (kind in ('sale', 'supply', 'material', 'equipment', 'other'));
