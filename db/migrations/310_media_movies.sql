-- 画像と動画の作成で、AI の動画を場面に入れられるようにする（仕様書 第64.8節・第64.10節）
--
-- 部品に AI の動画（movie）が増える。`seconds` は作った長さで、会社の月の上限を秒で数えるのに使う（確かめを通らなかった回も ok = false で残して数える）。
-- 巻き戻し: 前の版は movie の部品を読まないので、そのままでも動く。309 の決まりに戻すなら、先に `delete from media_parts where kind = 'movie'` を行う。

alter table media_parts drop constraint if exists media_parts_kind_check;
alter table media_parts add constraint media_parts_kind_check check (kind in ('image', 'photo', 'speech', 'clip', 'movie'));

alter table media_parts add column if not exists seconds integer not null default 0;
