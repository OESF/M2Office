-- 設備の特例（仕様書 第58.31.19節、ADR-0239）
--
-- bk_assets.incentive: 固定資産に使う設備の特例（中小企業投資促進税制・経営強化税制）。空は使わない。
--   {law, way, plan, use, certifiedOn, confirmedOn, number, checked}。控除の額と特別償却の額は保存せず、毎回計算する。
--
-- 巻き戻し: 前の版に戻しても動く（足した列は読まれない）。**特別償却を選んで決算を入れた年度は、前の版ではふつうの償却費で計算し直されるので、決算をやり直さない。**
--   列を消すなら alter table bk_assets drop column incentive;（決算に使った値なので、先に持ち出す）

alter table bk_assets add column if not exists incentive jsonb check (incentive is null or jsonb_typeof(incentive) = 'object');
