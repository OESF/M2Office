/**
 * @file 海外の都市の名前から、位置と時間帯を引く（仕様書 第9.5.5.1.7節、ADR-0236）。
 *
 * 表は `assets/places/cities.tsv`（GeoNames、CC BY 4.0）。推論に緯度と経度を書かせず、表に無い都市と、
 * 1 つに決まらない都市は `null` を返す（違う場所の天気を伝えないため）。
 */

import { readFile } from 'node:fs/promises';
import { appPath } from '../app-root.js';

/** 海外の都市。 */
export interface City {
  /** 英語の名前（「Portland, Oregon, US」） */
  label: string;
  /** 小数 2 桁の緯度と経度（都市の中心） */
  lat: number;
  lon: number;
  /** 時間帯（「America/Los_Angeles」） */
  zone: string;
}

/** これより人口が多ければ、同じ名前のほかの都市ではなく、その都市とみなす倍率。 */
const DOMINANT = 10;

/** 名前を比べる形にする（つづりの記号・空白・大文字の違いと、終わりの City を除く）。 */
const plain = (s: string): string => s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').normalize('NFC').toLowerCase().replace(/[\s.'’・-]/g, '').replace(/(?<=.)city$/, '');

/**
 * 都市の表から 1 つ選ぶ。
 *
 * @param table `cities.tsv` の中身
 * @param country 国か地域の 2 文字の記号（ISO 3166-1。「US」「TW」）
 * @param region 州や省の名前か番号（「Oregon」「OR」）。分からなければ空
 * @returns 無いか、1 つに決まらなければ `null`
 */
export function cityOf(table: string, country: string, name: string, region: string): City | null {
  const cc = country.trim().toUpperCase();
  const want = plain(name);
  if (!/^[A-Z]{2}$/.test(cc) || !want) return null;
  const all: (City & { code: string; region: string; people: number; own: boolean })[] = [];
  const start = table.indexOf(`\n>${cc}\t`);
  if (start < 0) return null;
  let group: string[] = [];
  for (const line of table.slice(start + 1).split('\n')) {
    if (line.startsWith('>')) {
      group = line.slice(1).split('\t');
      if (group[0] !== cc) break;
      continue;
    }
    const [names, lat, lon, people] = line.split('\t');
    const which = names ? names.split('|').findIndex((n) => plain(n) === want) : -1;
    if (!names || which < 0) continue;
    const [, code = '', area = '', zone = ''] = group;
    all.push({ own: which === 0, label: [names.split('|')[0], area, cc].filter(Boolean).join(', '), lat: Number(lat), lon: Number(lon), zone, code, region: area, people: Number(people) });
  }
  // 別の呼び方で当たったもの（「Hong Kong」とも呼ばれる九龍）より、その名前の都市を先にする
  const found = all.some((c) => c.own) ? all.filter((c) => c.own) : all;
  const at = plain(region);
  const inRegion = at ? found.filter((c) => plain(c.region) === at || c.code.toLowerCase() === at) : [];
  // 州の書き方が表と違うことがある（「台湾 台北市」）。その名前の都市が 1 つだけなら、州は見ない
  if (at && inRegion.length === 0 && found.length > 1) return null;
  const [first, second] = (inRegion.length > 0 ? inRegion : found).sort((a, b) => b.people - a.people);
  if (!first || (second && first.people < second.people * DOMINANT)) return null;
  return { label: first.label, lat: first.lat, lon: first.lon, zone: first.zone };
}

/** 表を読んで都市を探す。海外の出張があるときだけ読み、覚えておかない（ふだん使わない表に、メモリーを使わないため）。 */
export async function findCity(country: string, name: string, region: string): Promise<City | null> {
  return cityOf(await readFile(appPath('assets', 'places', 'cities.tsv'), 'utf8'), country, name, region);
}
