-- 録音から作った文書の文字起こし（業務「録音のまとめ」。仕様書 第9.5.5.3節、ADR-0221）。
-- 本文（body）と分けて持ち、文書の最後にはプログラムがそのまま付ける（作り直すたびに推論に書き写させない）。
-- transcript が null でない文書が、録音から作ったもの。transcript_shown は、文書に付けているか。
-- 巻き戻し: 列を消す（文書のファイルはそのまま残る。前の版に戻しても動く）。

alter table slide_decks add column if not exists transcript text;
alter table slide_decks add column if not exists transcript_shown boolean not null default true;
