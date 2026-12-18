-- 従業員の呼び名（愛称）。仕様書 第30.6.4節、ADR-0174
--
-- 受付係が社員証の打刻のときに、書いたとおりに呼ぶ名前。空なら、ふりがなの姓に「さん」を付けて呼ぶ。
--
-- 巻き戻し: 前の版に戻しても動く（足した列は読まれない）。
--   消すなら alter table hr_employees drop column call_name;

alter table hr_employees add column if not exists call_name text not null default '';
