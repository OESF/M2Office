/**
 * @file クルーのファイルのパスの見分け方と、画面で足すファイルの書き始めの中身（仕様書 第54.8.2節・第12.12.2節、Q-496）。
 *
 * M2Office が読むのは宣言の決まった場所だけで、それ以外の文字のファイルは、AI が本文に従って開く補助のファイルになる。
 * スキルの定義（`SKILL.md`）と同じく、場所と名前は決め打ちしない（`references/`・`assets/` は慣習の名前）。
 * 取り込み（core）と編集の画面（web）の両方が同じ見分け方を使うため、ここに置く。
 */

/** 宣言のファイルのパス（表・画面・決まり・入口・会社の決まり・基準のデータ・計算・箱に入れた画面）。M2Office が読んで組み立てる。 */
export const CREW_DECLARATION_FILE = /^((tables|screens|rules|triggers|company-rules)\/[^/]+\.json|data\/[^/]+\.(json|csv)|calc\/[^/]+\.(json|js)|views\/[^/]+\.(json|html))$/;

/** プログラムの置き場所。M2Office の中では動かさないので持たない（不変則 I-7）。 */
const SCRIPTS = 'scripts/';

/** M2Office がロールから組み立てるファイル（書く人は置かない。仕様書 第12.12.7節）。 */
const COMPILED = [/^manifest\.json$/, /^agents\/[^/]+\.json$/];

/** パスの長さの上限。 */
const CREW_PATH_MAX = 200;

/** クルーのファイルが何として働くか。 */
export type CrewFileKind =
  /** ロール（`ROLE.md`）。消せない */
  | 'role'
  /** M2Office が読む宣言・説明（表・決まり・入口・画面・評価のケース・会社ごとの設定・コネクタ・ヘルプ・点検の観点・アイコン） */
  | 'declaration'
  /** AI が本文に従って開く資料（`references/`・`assets/` などの文字のファイル） */
  | 'supporting'
  /** 持てない（`scripts/` の下・危ないパス） */
  | 'blocked';

/** M2Office が読む、宣言の場所のほかのファイル（パス → 呼び方）。 */
const READ_BY_M2OFFICE: [RegExp, string][] = [
  [/^HELP\.md$/, '使う人への説明'],
  [/^REVIEW\.md$/, '点検の観点'],
  [/^README\.md$/, '説明'],
  [/^settings\.json$/, '会社ごとの設定'],
  [/^icon\.png$/, 'アイコン'],
  [/^evals\/[^/]+\.json$/, '評価のケース'],
  [/^connectors\/[^/]+\.json$/, '接続の宣言'],
];

/** 宣言の場所の呼び方。 */
const DECLARATION_LABELS: [RegExp, string][] = [
  [/^tables\//, '表'],
  [/^screens\//, '画面の並べ方'],
  [/^rules\//, '決まり'],
  [/^triggers\//, '入口'],
  [/^company-rules\//, '会社の決まり'],
  [/^data\//, '基準のデータ'],
  [/^calc\//, '計算'],
  [/^views\//, '箱に入れた画面'],
];

/**
 * パスとして使えないなら、その理由。使えるなら `null`。
 *
 * @remarks `..`・先頭の `/`・`\`・空の区切り・`.` で始まる名前（隠しファイル）・制御文字を断る。名前の文字（日本語・大文字）は問わない
 */
export function crewPathProblem(path: string): string | null {
  if (!path || path.length > CREW_PATH_MAX) return `パスは ${CREW_PATH_MAX} 字までで入れてください`;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\\]/.test(path)) return 'パスに使えない文字があります';
  if (path.startsWith('/')) return 'パスはクルーのフォルダからの形で入れてください（先頭の / は要りません）';
  const parts = path.split('/');
  if (parts.some((p) => p === '' || p === '.' || p === '..')) return 'パスの区切りが正しくありません';
  if (parts.some((p) => p.startsWith('.'))) return '「.」で始まる名前は使えません';
  if (path.startsWith(SCRIPTS)) return 'scripts/ の下には置けません（プログラムは M2Office の中で動かしません）';
  if (COMPILED.some((re) => re.test(path))) return 'M2Office がロールから組み立てるファイルなので、置けません';
  return null;
}

/**
 * パスのファイルが何として働くか（第54.8.2節「ファイルを足す・消す」）。
 *
 * @returns 種類と、画面に出す呼び方。持てないときは理由
 */
export function crewFileKind(path: string): { kind: CrewFileKind; label: string } {
  const problem = crewPathProblem(path);
  if (problem) return { kind: 'blocked', label: problem };
  if (path === 'ROLE.md' || path === 'SKILL.md') return { kind: 'role', label: 'ロール' };
  if (CREW_DECLARATION_FILE.test(path)) return { kind: 'declaration', label: DECLARATION_LABELS.find(([re]) => re.test(path))?.[1] ?? '宣言' };
  const read = READ_BY_M2OFFICE.find(([re]) => re.test(path));
  if (read) return { kind: 'declaration', label: read[1] };
  return { kind: 'supporting', label: 'AI が参照する資料' };
}

/** 補助のファイルとして持てるパスか（宣言とロールのほかで、持てるもの）。 */
export function isSupportingPath(path: string): boolean {
  return crewFileKind(path).kind === 'supporting';
}

/** 書き始めの中身を作るための、クルーのいまの形。 */
export interface CrewStarterContext {
  /** 表の鍵と、項目の鍵（先頭から） */
  tables: { key: string; fields: string[] }[];
  /** 業務の名前（ROLE.md の `name`） */
  agent: string;
}

/**
 * 画面で足すファイルの書き始めの中身（第54.8.2節「書き始め」）。
 *
 * @remarks
 * 表・決まり・入口・画面の並べ方・評価のケース・会社ごとの設定は、クルーのいまの表と業務を使った、確かめを通る最小の形にする。
 * 決まりと画面の並べ方は表が要るので、表が無ければ鍵の場所を空けた形になる（確かめで足りないところが分かる）。
 * ほかの宣言（基準のデータ・計算・箱に入れた画面・コネクタ）は対のファイルや細かい決まりがあるので空の形、資料は空にする
 */
export function crewFileStarter(path: string, ctx: CrewStarterContext): string {
  const key = path.split('/').pop()!.replace(/\.[^.]+$/, '');
  const table = ctx.tables[0];
  const json = (v: unknown) => `${JSON.stringify(v, null, 2)}\n`;
  if (/^tables\/[^/]+\.json$/.test(path)) {
    return json({ name: key, scope: 'shared', fields: [{ key: 'name', name: '名前', type: 'text', required: true }] });
  }
  if (/^rules\/[^/]+\.json$/.test(path)) {
    return json({ name: key, table: table?.key ?? '', when: { kind: 'created' }, do: [{ type: 'notify', to: ['creator'], text: '記録が足されました' }] });
  }
  if (/^triggers\/[^/]+\.json$/.test(path)) {
    return json({ name: key, when: { every: 'weekdays', time: '09:00' }, agent: ctx.agent });
  }
  if (/^screens\/[^/]+\.json$/.test(path)) {
    return json({ table: table?.key ?? '', list: { columns: (table?.fields ?? []).slice(0, 3) } });
  }
  if (/^company-rules\/[^/]+\.json$/.test(path)) {
    return json({
      title: '（決まりの題名）', questions: [{ id: 'person', topic: '受け持つ人', text: 'だれが受け持ちますか。', fields: [{ id: 'name', label: '受け持つ人', type: 'text' }] }],
      parts: [{ id: 'person', version: 1, heading: '受け持つ人', obligation: false, text: ['受け持つ人は、{person.name}とする。'] }],
    });
  }
  if (/^evals\/[^/]+\.json$/.test(path)) {
    return json({ agent: ctx.agent, cases: [{ name: 'うまくいく場合', input: {}, expect: '期待する結果' }] });
  }
  if (path === 'settings.json') return json({ items: [] });
  if (/\.json$/.test(path) && crewFileKind(path).kind === 'declaration') return json({});
  return '';
}
