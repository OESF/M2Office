-- 拡張機能（クルー）が足した会社の決まり（仕様書 第63.19.6節、第 0.782.0 版）
--
-- 種類の名前が「ext:拡張機能の ID:鍵」の形になり、長くなるので、長さの上限を 40 字から 200 字に広げる。
--
-- 巻き戻し: 前の版に戻しても動く。ただし、クルーが足した決まりの下書きと記録があると、前の版の「会社の決まり」の画面が開けないので、
--   戻す前に、kind が 'ext:' で始まる行の status を 'dropped' にする（社内規程に入れた文書は、そのまま残る）。

alter table company_rule_drafts drop constraint if exists company_rule_drafts_kind_check;
alter table company_rule_drafts add constraint company_rule_drafts_kind_check check (char_length(kind) between 1 and 200);
