/**
 * @file 営業の数字を、意思決定支援の材料にする（仕様書 第60.18.9節、第43章）。
 *
 * 会計の数字（第58.25節）と同じ形で、プログラムが作った文のまま渡す。お客様の名前と商談の題名は渡さず、「いちばん大きい商談」のように言い換える。
 * 見せる人を決めたお客様の商談は、だれが始めた相談でも入れない（相談は、顧客管理を使えるほかの人に共有できるため）。
 */

import type { DecisionSalesPort } from '../decisions/books.js';
import type { Repository } from '../repository/types.js';
import { figureLines, leftText } from './forecast.js';
import type { CrmService } from './service.js';

const yen = (n: number) => `${Math.round(n).toLocaleString('ja-JP')} 円`;
const monthText = (m: string) => `${m.slice(0, 4)} 年 ${Number(m.slice(5))} 月`;
const RANK = ['いちばん大きい商談', '2 番目に大きい商談', '3 番目に大きい商談'];

/** 意思決定支援が使う口を作る。 */
export function decisionSales(service: CrmService, repo: Repository): DecisionSalesPort {
  const canView = async (who: { tenantId: string; userId: string }) => !!(await service.access(who.tenantId, who.userId));
  return {
    canView,
    async viewers(tenantId) {
      const out: string[] = [];
      for (const u of await repo.listUsers(tenantId)) if (u.status === 'active' && await canView({ tenantId, userId: u.id })) out.push(u.id);
      return out;
    },
    async materials(who) {
      if (!(await canView(who))) return [];
      const { forecast: f, deals, half, stalled } = await service.figures(who.tenantId);
      const left = leftText(f);
      const quiet = f.months.every((m) => !m.wonCount && !m.count) && !left.length && !half.won.count && !half.lost.count;
      if (quiet) return [];
      const sum = (s: { won: number; forecast: number; estimated: number; all: number }) =>
        `${yen(s.won + s.forecast)}（まとまった額 ${yen(s.won)}、動いている商談の見込み ${yen(s.forecast)}${s.estimated ? `。うち推定 ${yen(s.estimated)}` : ''}）。すべてまとまれば ${yen(s.won + s.all)}`;
      const open = deals.filter((d) => !d.won).slice(0, 3);
      return [
        {
          title: `営業の数字: 売上の見込み（${f.asOf} の時点。税込。予想で、帳簿の数字とは別のもの）`,
          summary: [
            `- 今月から 3 か月: ${sum(f.quarter)}`, ...(f.year ? [`- 今の年度（${monthText(f.year.from)}〜${monthText(f.year.to)}）: ${sum(f.year)}`] : []),
            '', '| 月 | 合わせて | まとまった額 | 動いている商談の見込み | すべてまとまったとき |', '|---|---|---|---|---|', ...f.months.map((m) => `| ${monthText(m.month)} | ${yen(m.won + m.forecast)} | ${yen(m.won)} | ${yen(m.forecast)} | ${yen(m.won + m.all)} |`), '',
            ...open.map((d, i) => `- ${RANK[i]}: ${yen(d.amount ?? 0)}${d.estimated ? '（推定）' : ''}・確度 ${d.probability}%・${monthText(d.month)}`),
            ...(left.length ? [`- 見込みに入れていないもの: ${left.join('・')}`] : []),
          ].join('\n'),
        },
        { title: '営業の数字: 直近 6 か月の商談（今月を含む）', summary: [...figureLines(half), `いま止まっている商談 ${stalled} 件`].map((x) => `- ${x}`).join('\n') },
      ];
    },
  };
}
