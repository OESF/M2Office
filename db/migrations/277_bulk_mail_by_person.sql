-- まとめてのメールを、人が書いたか（仕様書 第14.3.6.2節・第27.9.1節、ADR-0199）
--
-- 人が画面で書いた下書きは「人が動かすもの」として、AI のためのつなぎ（MCP）を通さずに送る。AI が下書きしたものは false のまま。
-- 前からある下書きは、どちらか分からないので false（AI が動かすもの）として扱う。
--
-- 巻き戻し: 列を足すだけなので、前の版に戻しても動く。消すなら、列 by_person を落とす。

alter table bulk_mails add column if not exists by_person boolean not null default false;
