# 海外の都市の位置の表

ブリーフで海外の出張先の天気を伝えるときに、都市の名前から緯度・経度・時間帯を引くための表です（仕様書 第9.5.5.1.7節、ADR-0236）。

| 項目 | 中身 |
|---|---|
| ファイル | `cities.tsv` |
| もと | [GeoNames](https://www.geonames.org/) の `cities15000`（人口 15,000 人以上の都市）と `admin1CodesASCII`。2027-01-01 に取得 |
| 利用条件 | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)。出どころをリポジトリの `NOTICE` に書いています |
| 変えたところ | 項目を選び、緯度と経度を小数 2 桁に丸め、日本の都市を除きました |

作り直すときは、<https://download.geonames.org/export/dump/> から 2 つのファイルを取って 1 つのフォルダに置き、`node scripts/gen-cities.mjs <フォルダ>` を流します。直接は書き換えません。
