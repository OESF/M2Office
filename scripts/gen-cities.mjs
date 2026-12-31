/**
 * @file 海外の都市の位置の表（assets/places/cities.tsv）を作る（仕様書 第9.5.5.1.7節、ADR-0236）。
 *
 * もとは GeoNames の「人口 15,000 人以上の都市」（CC BY 4.0）。要る項目だけを残し、日本の都市は除く（国内は気象庁の区域で決める）。
 * 使い方: https://download.geonames.org/export/dump/ から cities15000.zip を広げたものと admin1CodesASCII.txt を 1 つのフォルダに置き、
 *   node scripts/gen-cities.mjs <フォルダ>
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.argv[2];
if (!dir) { console.error('使い方: node scripts/gen-cities.mjs <GeoNames のファイルを置いたフォルダ>'); process.exit(1); }
const rows = (f) => readFileSync(join(dir, f), 'utf8').split('\n').filter(Boolean).map((l) => l.split('\t'));

/** この人口から上の都市には、別の呼び方も入れる（「Saigon」「Bombay」、カタカナ）。 */
const ALIAS_FROM = 300_000;
const LATIN = /^[A-Za-z][A-Za-z .'-]*$/;
const KANA = /^[ァ-ヶー・]+$/;

const regions = new Map(rows('admin1CodesASCII.txt').map((r) => [r[0], r[2]]));
const groups = new Map();
for (const r of rows('cities15000.txt')) {
  const [name, ascii, cc, admin, people, zone] = [r[1], r[2], r[8], r[10], Number(r[14]), r[17]];
  if (cc === 'JP' || !zone) continue;
  const key = `>${cc}\t${admin}\t${regions.get(`${cc}.${admin}`) ?? ''}\t${zone}`;
  const alias = people < ALIAS_FROM ? [] : r[3].split(',').filter((x) => (LATIN.test(x) && x.length > 3 && x !== x.toUpperCase()) || KANA.test(x));
  const names = [...new Set([ascii, name, ...alias])].filter((x) => x && !x.includes('|'));
  const list = groups.get(key) ?? groups.set(key, []).get(key);
  list.push([names.join('|'), Number(r[4]).toFixed(2), Number(r[5]).toFixed(2), people].join('\t'));
}
const out = [
  '# 海外の都市の位置。GeoNames (https://www.geonames.org/) cities15000 をもとに、項目を選んで作った。CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/)',
  '# 「>」の行は国・州の番号・州の名前・時間帯。続く行は、名前（| で区切る）・緯度・経度・人口。作り直しは scripts/gen-cities.mjs',
  ...[...groups].sort(([a], [b]) => (a < b ? -1 : 1)).flatMap(([k, v]) => [k, ...v.sort()]),
];
writeFileSync(new URL('../assets/places/cities.tsv', import.meta.url), `${out.join('\n')}\n`);
console.log(`${[...groups.values()].flat().length} 都市を書きました`);
