-- 個人事業の会計の段 2（仕様書 第61.10節、ADR-0194）。決算と、青色申告決算書・収支内訳書。
--
-- bk_assets.business_pct: 固定資産を事業に使う割合（%）。空は全部を事業に使う。自宅の一部を店にした建物や、仕事にも使う自家用車の
--   償却費のうち、事業でない分を経費にせず事業主貸にする（決算書 3 ページの「事業専用割合」）。法人の会計では使わない。
-- bk_returns.kind に 'sole' を足す: 年ごとの決算書への答え（e-Tax で送るか・特殊事情）。決算書は保存せず、毎回帳簿から計算する。
--
-- 巻き戻し: 前の版に戻しても動く（足した列と行は読まれない。割合を入れた資産は、前の版では全部を償却費にする）。
--   列を消すなら alter table bk_assets drop column business_pct;（**決算に使った値なので、先に持ち出す**）

alter table bk_assets add column if not exists business_pct integer check (business_pct between 0 and 100);

alter table bk_returns drop constraint if exists bk_returns_kind_check;
alter table bk_returns add constraint bk_returns_kind_check check (kind in ('consumption', 'corporate', 'sole'));
