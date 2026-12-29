-- コラムが WordPress で公開された日時（仕様書 第34.22節）。Webの分析の移り変わりの図に、公開した月の印を付けるのに使う。
-- 見回り（週に 1 回）が WordPress に問い合わせて入れる。分からないものは空のまま（推し量らない）。
-- 巻き戻し: 列を足すだけ。前の版に戻しても動く。消すなら alter table web_columns drop column published_at;

alter table web_columns add column if not exists published_at timestamptz;
