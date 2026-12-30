/**
 * @file 政府統計の総合窓口（e-Stat）の API の口（仕様書 第43.20.9節）。表の一覧・表の分類・値の 3 つだけを使う。
 *
 * - **送るのは番号だけ**。言葉での検索の口は作らない（会社の情報が、探す言葉に混ざる余地を残さない）。番号の形でないものは、送る前に断る。
 * - アプリケーション ID は URL に付けるしかないので、URL も、通信の誤りの文も、外へ出さない（ログ・画面・例外の文に入れない）。
 * - 誤りは HTTP の番号ではなく、中の `STATUS` で見分ける（無い表を引いても HTTP は 200 で返る）。
 */

/** 表の 1 つ（一覧の行）。 */
export interface EstatTable {
  id: string;
  title: string;
  /** 統計の名前と、その中の分け方（「家計調査 家計収支編 二人以上の世帯」） */
  name: string;
  updated: string;
}

/** 分類の 1 つ（品目・業種・地域・時期など）。 */
export interface EstatClass {
  code: string;
  name: string;
  level: number;
  parent: string | null;
  unit: string | null;
}

/** 表の中身の形。 */
export interface EstatMeta {
  id: string;
  /** 統計の名前（「消費者物価指数」） */
  stat: string;
  /** 作った役所 */
  org: string;
  /** 軸の ID（`tab`・`cat01`・`area`・`time`）ごとの分類 */
  axes: Record<string, EstatClass[]>;
}

/** 値の 1 つ。 */
export interface EstatValue {
  /** 軸の ID ごとの番号 */
  at: Record<string, string>;
  /** 数でない印（`-`・`X`・`***`）のときは `null` */
  value: number | null;
  unit: string | null;
}

/** e-Stat から読む口。 */
export interface EstatApi {
  tables(statsCode: string): Promise<EstatTable[]>;
  meta(tableId: string): Promise<EstatMeta>;
  /** 軸の ID ごとに、引く番号を渡す。 */
  values(tableId: string, pick: Record<string, string[]>): Promise<EstatValue[]>;
}

/** e-Stat から読めなかった。 */
export class EstatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EstatError';
  }
}

const BASE = 'https://api.e-stat.go.jp/rest/3.0/app/json/';
const TIMEOUT_MS = 30_000;
/** 1 つの軸で引ける番号の数（API の決まり）。 */
const CODES_MAX = 100;
/** 番号の形（表・分類・時期）。 */
const CODE = /^[0-9A-Za-z-]{1,20}$/;
/** 軸の ID から、絞り込みの引数の名前にする。 */
const PARAM: Record<string, string> = { tab: 'cdTab', area: 'cdArea', time: 'cdTime' };

type Json = Record<string, unknown>;
const list = (x: unknown): Json[] => (x === undefined || x === null ? [] : Array.isArray(x) ? x : [x]) as Json[];
/** `{ "$": "文" }` の形でも、文だけでも来る。 */
const text = (x: unknown): string => String((x && typeof x === 'object' ? (x as Json)['$'] : x) ?? '').trim();
const dig = (x: unknown, ...path: string[]): unknown => path.reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Json)[k] : undefined), x);

/** 本物の e-Stat。 */
export class HttpEstat implements EstatApi {
  /**
   * @param appId 配備ごとに運営が登録したアプリケーション ID（`ESTAT_APP_ID`）。会社には渡さない
   * @param fetcher 通信（自動テストで差し替える）
   */
  constructor(private readonly appId: string, private readonly fetcher: typeof fetch = fetch) {}

  async tables(statsCode: string): Promise<EstatTable[]> {
    const j = await this.get('getStatsList', { statsCode, explanationGetFlg: 'N' }, 'GET_STATS_LIST');
    const out = new Map<string, EstatTable>();
    for (const t of list(dig(j, 'DATALIST_INF', 'TABLE_INF'))) {
      const id = text(t['@id']);
      if (id && !out.has(id)) out.set(id, { id, title: text(t['TITLE']), name: text(t['STATISTICS_NAME']), updated: text(t['UPDATED_DATE']) });
    }
    return [...out.values()];
  }

  async meta(tableId: string): Promise<EstatMeta> {
    const j = await this.get('getMetaInfo', { statsDataId: tableId, explanationGetFlg: 'N' }, 'GET_META_INFO');
    const axes: EstatMeta['axes'] = {};
    for (const o of list(dig(j, 'METADATA_INF', 'CLASS_INF', 'CLASS_OBJ'))) {
      axes[text(o['@id'])] = list(o['CLASS']).map((c) => ({
        code: text(c['@code']), name: text(c['@name']), level: Number(c['@level']) || 1, parent: text(c['@parentCode']) || null, unit: text(c['@unit']) || null,
      }));
    }
    const info = dig(j, 'METADATA_INF', 'TABLE_INF');
    return { id: tableId, stat: text(dig(info, 'STAT_NAME')), org: text(dig(info, 'GOV_ORG')), axes };
  }

  async values(tableId: string, pick: Record<string, string[]>): Promise<EstatValue[]> {
    const params: Record<string, string> = { statsDataId: tableId, metaGetFlg: 'N', explanationGetFlg: 'N', annotationGetFlg: 'N' };
    for (const [axis, codes] of Object.entries(pick)) {
      if (!codes.length || codes.length > CODES_MAX) throw new EstatError('引く番号の数が決まりに合いません');
      params[PARAM[axis] ?? `cd${axis.charAt(0).toUpperCase()}${axis.slice(1)}`] = codes.join(',');
    }
    const j = await this.get('getStatsData', params, 'GET_STATS_DATA');
    return list(dig(j, 'STATISTICAL_DATA', 'DATA_INF', 'VALUE')).map((v) => {
      const raw = text(v['$']).replace(/,/g, '');
      const at = Object.fromEntries(Object.entries(v).filter(([k]) => k.startsWith('@') && k !== '@unit').map(([k, x]) => [k.slice(1), String(x)]));
      return { at, value: /^-?\d+(\.\d+)?$/.test(raw) ? Number(raw) : null, unit: text(v['@unit']) || null };
    });
  }

  /** @throws {EstatError} 届かない・断られた。文に URL も ID も入れない */
  private async get(api: string, params: Record<string, string>, root: string): Promise<unknown> {
    for (const [k, v] of Object.entries(params)) {
      if (!v.split(',').every((x) => CODE.test(x))) throw new EstatError(`番号でないものは送りません（${k}）`);
    }
    let j: unknown;
    try {
      const res = await this.fetcher(`${BASE}${api}?${new URLSearchParams({ appId: this.appId, lang: 'J', ...params }).toString()}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
      j = dig(await res.json(), root);
    } catch {
      throw new EstatError('e-Stat に届きませんでした');
    }
    const status = Number(dig(j, 'RESULT', 'STATUS') ?? Number.NaN);
    // 0 は正しく終わった、1 は当てはまる値が無い、2 は一部だけ。100 からは誤り
    if (!(status >= 0 && status < 100)) throw new EstatError(`e-Stat が答えませんでした（${Number.isFinite(status) ? status : '形が違います'}）`);
    return j;
  }
}
