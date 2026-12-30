/**
 * @file 配った案内（まとめてのメールとお知らせ）の効果の表示（仕様書 第60.19.4節）。お知らせの 1 件・まとめてのメール・名刺の詳細で同じものを使う。
 *
 * 「この案内から」（案内への返信か、中身が案内のこと）と「案内の後に」（配った相手だが、案内のこととは言い切れない）を分けて並べる。
 * 返事を数えられないときは 0 件と書かず、そう伝える。見られないお客様の分があれば「見られるお客様の分だけ」と添える。
 */

import { useEffect, useState } from 'react';
import { CRM_OUTREACH_KIND_LABELS, outreachFigures, outreachReach, type CrmOutreachEffect, type CrmOutreachItem } from '@m2office/shared';
import { api } from './api.js';
import { PAGE_SIZE, Pager } from './Pager.js';

const day = (iso: string) => new Date(iso).toLocaleDateString('ja-JP', { timeZone: 'Asia/Tokyo', month: 'numeric', day: 'numeric' });

/** つながったものの一覧（1 つの分け方の分）。 */
function Items({ title, items, onCustomer }: { title: string; items: CrmOutreachItem[]; onCustomer: (accountId: string) => void }) {
  const [page, setPage] = useState(0);
  if (!items.length) return null;
  return (
    <>
      <h4>{title}</h4>
      <ul className="crm-outreach-items">
        {items.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).map((x, i) => (
          <li key={`${x.kind}-${x.at}-${i}`}>
            <span className="muted">{day(x.at)}</span> <span className="badge">{CRM_OUTREACH_KIND_LABELS[x.kind]}</span>{' '}
            {x.accountId ? <button className="link" onClick={() => onCustomer(x.accountId)}>{x.accountName}</button> : <span className="muted">お客様の記録が無い方</span>}
            {x.basis && <span className="small muted">　{x.basis}</span>}
          </li>
        ))}
      </ul>
      <Pager page={page} total={items.length} onPage={setPage} />
    </>
  );
}

/** 案内 1 つの、分かった数とつながったもの。 */
export function OutreachBody({ effect: e, onCustomer }: { effect: CrmOutreachEffect; onCustomer: (accountId: string) => void }) {
  return (
    <div className="crm-outreach">
      <p>{outreachReach(e)}</p>
      {e.countedAt && <ul className="crm-outreach-figures">{outreachFigures(e).map((f) => <li key={f}>{f}</li>)}</ul>}
      <p className="small muted">
        {[
          !e.countedAt ? 'まだ数えていません（1 日に 1 回数えます）' : e.ended ? `${day(e.until)}までの数` : `${day(e.countedAt)}までの数（${day(e.until)}まで数えます）`,
          ...(e.partial ? ['見られるお客様の分だけ'] : []), ...(e.shared ? [] : ['自分だけに見えます']),
        ].join('・')}
      </p>
      <Items title="この案内から" items={e.items.filter((x) => x.direct)} onCustomer={onCustomer} />
      <Items title="案内の後に" items={e.items.filter((x) => !x.direct)} onCustomer={onCustomer} />
    </div>
  );
}

/** お知らせ 1 件の効果（まだ記録が無ければ何も出さない）。 */
export function AnnouncementEffect({ id, changeKey, onCustomer }: { id: string; changeKey: string; onCustomer: (accountId: string) => void }) {
  const [effect, setEffect] = useState<CrmOutreachEffect | null>(null);
  useEffect(() => {
    let on = true;
    setEffect(null);
    api.crm.outreach('announcement', id).then((r) => { if (on) setEffect(r.outreaches[0] ?? null); }).catch(() => undefined);
    return () => { on = false; };
  }, [id, changeKey]);
  return effect && <div className="card"><h3>案内の効果</h3><OutreachBody effect={effect} onCustomer={onCustomer} /></div>;
}

/** 送ったまとめてのメールと、その効果（新しい順。押すと中身を開く）。 */
export function SentMailEffects({ onCustomer }: { onCustomer: (accountId: string) => void }) {
  const [list, setList] = useState<CrmOutreachEffect[]>([]);
  const [page, setPage] = useState(0);
  useEffect(() => { api.crm.outreach('bulk').then((r) => setList(r.outreaches)).catch(() => undefined); }, []);
  if (!list.length) return null;
  return (
    <section className="crm-outreach-list">
      <h3>送ったメール</h3>
      {list.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).map((e) => (
        <details key={e.id}>
          <summary>{day(e.sentAt)}　{e.title}<span className="small muted">　{outreachReach(e)}{e.countedAt ? `・${outreachFigures(e).join('・')}` : ''}</span></summary>
          <OutreachBody effect={e} onCustomer={onCustomer} />
        </details>
      ))}
      <Pager page={page} total={list.length} onPage={setPage} />
    </section>
  );
}
