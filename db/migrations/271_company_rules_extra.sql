-- 会社の決まりづくりの段 2（仕様書 第63.18節、第 0.779.0 版）
--
-- company_rule_drafts.extra: 就業規則の形・従業員の代表の意見を聴いた日と名前・不利になる直しのわけ・一緒に登録した「育児と介護の決まり」・届け出た日。
--   ほかの決まりでは空のまま使う。
--
-- 巻き戻し: 前の版に戻しても動く（足した列は読まれない）。消すなら alter table company_rule_drafts drop column extra。

alter table company_rule_drafts add column if not exists extra jsonb not null default '{}';
