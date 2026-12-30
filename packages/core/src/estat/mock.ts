/**
 * @file 見本の e-Stat（外につながない見本の会社と、自動テストで使う）。数字は架空で、表の形は本物に合わせてある。
 */

import type { EstatApi, EstatClass, EstatMeta, EstatTable, EstatValue } from './api.js';

const c = (code: string, name: string, level = 1, parent: string | null = null, unit: string | null = null): EstatClass => ({ code, name, level, parent, unit });
const month = (y: number, m: number) => c(`${y}00${String(m).padStart(2, '0')}${String(m).padStart(2, '0')}`, `${y}年${m}月`);
const months = Array.from({ length: 60 }, (_, i) => { const at = 2026 * 12 + 11 - i; return month(Math.floor(at / 12), (at % 12) + 1); });
const year = (y: number) => c(`${y}000000`, `${y}年`);

const TABLES: Record<string, { code: string; table: EstatTable; meta: EstatMeta }> = {
  '0004052037': {
    code: '00200573', table: { id: '0004052037', title: '消費者物価指数（2025年基準）', name: '2025年基準消費者物価指数', updated: '2026-12-25' },
    meta: {
      id: '0004052037', stat: '消費者物価指数', org: '総務省',
      axes: {
        tab: [c('1', '指数'), c('2', '前月比・前年比・前年度比', 1, null, '%'), c('3', '前年同月比', 1, null, '%')],
        cat01: [c('0001', '0001 総合'), c('0002', '0002 食料'), c('1071', '1071 小麦粉', 6, '0002'), c('1451', '1451 バター', 6, '0002'), c('1761', '1761 ケーキ', 6, '0002'), c('9511', '9511 理髪料', 6)],
        area: [c('00000', '全国'), c('34100', '34100 広島市'), c('13100', '13100 東京都区部')], time: months,
      },
    },
  },
  '0004005687': {
    code: '00200553', table: { id: '0004005687', title: '産業(小分類)別全事業所数－全国、都道府県、市区町村', name: '令和３年経済センサス‐活動調査', updated: '2023-06-27' },
    meta: {
      id: '0004005687', stat: '経済センサス‐活動調査', org: '総務省・経済産業省',
      axes: {
        tab: [c('102-2021', '事業所数', 1, null, '事業所')],
        cat01: [c('AS', '全産業'), c('78', '洗濯・理容・美容・浴場業', 4), c('780', '管理，補助的経済活動を行う事業所（78_洗濯・理容・美容・浴場業）', 5, '78'), c('783', '美容業', 5, '78'), c('833', '歯科診療所', 5)],
        area: [c('00000', '全国'), c('13000', '東京都', 1), c('13206', '府中市', 2, '13000'), c('34000', '広島県', 1), c('34207', '福山市', 2, '34000'), c('34208', '府中市', 2, '34000')], time: [year(2021)],
      },
    },
  },
};

/** 見本の e-Stat。値は番号から決まる。 */
export class MockEstat implements EstatApi {
  /** 送られた番号（自動テストで、分類にある番号だけかを確かめる）。 */
  readonly asked: { table: string; pick: Record<string, string[]> }[] = [];

  async tables(statsCode: string): Promise<EstatTable[]> {
    return Object.values(TABLES).filter((t) => t.code === statsCode).map((t) => t.table);
  }

  async meta(tableId: string): Promise<EstatMeta> {
    const t = TABLES[tableId];
    if (!t) throw new Error('見本に無い統計です');
    return t.meta;
  }

  async values(tableId: string, pick: Record<string, string[]>): Promise<EstatValue[]> {
    this.asked.push({ table: tableId, pick });
    const axes = Object.keys(pick);
    const rows = axes.reduce<Record<string, string>[]>((acc, a) => acc.flatMap((r) => pick[a]!.map((code) => ({ ...r, [a]: code }))), [{}]);
    return rows.map((at) => {
      // 本物と同じように、いちばん新しい月は全国の値がまだ無い
      const none = at['time'] === months[0]!.code;
      const age = months.findIndex((m) => m.code === at['time']);
      const value = tableId === '0004005687' ? ({ '00000': 180_000, '34000': 4200, '34207': 720, '34208': 60, '13206': 210 } as Record<string, number>)[at['area']!] ?? 0
        : at['tab'] === '3' ? 3.2 : Math.round((112 - Math.floor(age / 12) * 4) * 10) / 10;
      return { at, value: none ? null : value, unit: at['tab'] === '3' ? '%' : tableId === '0004005687' ? '事業所' : null };
    });
  }
}
