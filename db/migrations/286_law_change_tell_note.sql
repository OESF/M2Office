-- 会社に知らせる文を作れなかったわけ（仕様書 第59.12.7節、ADR-0211、第 0.803.0 版）
--
-- 元の文に変わる中身が書かれていない変更（通達の表紙だけのものなど）は、文を作らず、わけを残して画面に出す。
-- わけのあるものは、見回りが同じ文を何度も AI に読ませない。
--
-- 巻き戻し: 列を足すだけ。前の版に戻しても動く。消すなら alter table ops.law_changes drop column tell_note;

alter table ops.law_changes add column if not exists tell_note text not null default '';
