/**
 * @file 顧客管理の「この人の記録」と「5 年たったお客様」（仕様書 第60.18.10節）。どちらも会社の管理者だけに出す。
 *
 * - この人の記録: 本人から求められたときに、名刺・問い合わせ・出来事・フォローを集めて 1 つの Word にするか、まとめて削除する。
 *   渡すもの・消すものは 1 つずつ外せる。ほかの人のことが書かれたものと、別の人かもしれないものには印を付け、後のものは初めから外しておく。
 *   本人に送るのは人で、ここからは送らない
 * - 5 年たったお客様: 取引なしで、最後の出来事から 5 年たったもの。選んで削除する（自動では消さない）
 *
 * 削除は元に戻せないので、どちらも数を見せて 1 度だけ確かめる。
 */

import { useEffect, useMemo, useState } from 'react';
import { CRM_KEEP_YEARS, CRM_PERSON_ITEM_LABELS, type CrmExpiredAccount, type CrmPerson, type CrmPersonErased, type CrmPersonItemKind, type CrmPersonRecord } from '@m2office/shared';
import { api, describeError } from './api.js';
import { BackButton } from './back-button.js';

type Count = { label: string; count: number };
const KINDS = Object.keys(CRM_PERSON_ITEM_LABELS) as CrmPersonItemKind[];
const counts = (list: Count[]) => list.filter((x) => x.count > 0).map((x) => `${x.label} ${x.count} 件`).join('・');
const dateOf = (on: string) => on.replaceAll('-', '/');

/** お客様に結んだ人の一覧。押すと、その人の記録を開く。管理者でなければ何も出さない。 */
export function CrmPeople({ accountId, onChanged, onGone }: { accountId: string; onChanged: () => void; onGone: () => void }) {
  const [people, setPeople] = useState<CrmPerson[]>([]);
  const [of, setOf] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  useEffect(() => { api.crm.people(accountId).then((r) => setPeople(r.people)).catch(() => setPeople([])); }, [accountId, version]);
  const [done, setDone] = useState<CrmPersonErased | null>(null);
  if (!people.length && !done) return null;
  const erased = (r: CrmPersonErased) => { setOf(null); setDone(r); if (!r.account) { setVersion((n) => n + 1); onChanged(); } };
  return (
    <section className="crm-stack crm-people">
      <h4>連絡先</h4>
      {people.map((p) => (
        <div key={p.of} className="crm-stack">
          <div className="row">
            <span>{p.name}{p.detail && <span className="small muted">　{p.detail}</span>}</span>
            <button className="btn ghost small" aria-expanded={of === p.of} onClick={() => { setDone(null); setOf(of === p.of ? null : p.of); }}>この人の記録</button>
          </div>
          {of === p.of && <PersonRecord accountId={accountId} of={of} name={p.name} onDone={erased} onClose={() => setOf(null)} />}
        </div>
      ))}
      {done && <Erased r={done} onClose={() => (done.account ? onGone() : setDone(null))} />}
    </section>
  );
}

/** 削除した数と、残したもの。 */
function Erased({ r, onClose }: { r: CrmPersonErased; onClose: () => void }) {
  const gone = counts([{ label: '名刺', count: r.cards }, { label: '問い合わせ', count: r.inquiries }, { label: '出来事', count: r.events }, { label: 'フォロー', count: r.followups }]);
  return (
    <div className="card crm-stack crm-person">
      <p role="status">
        {gone ? `${gone}を削除しました。` : ''}{r.deals > 0 ? `商談 ${r.deals} 件から名前を消しました。` : ''}{r.account ? 'お客様の記録もすべて削除しました。' : ''}
        {r.kept.length > 0 ? `残したもの: ${counts(r.kept)}。` : ''}「自分だけ」の名刺を持っている人がいれば、削除を頼む知らせを送りました。
      </p>
      {r.failed > 0 && <p className="error">{r.failed} 件は削除できませんでした。時間をおいて、もう一度お試しください。</p>}
      <div className="row"><button className="btn ghost small" onClick={onClose}>閉じる</button></div>
    </div>
  );
}

/** 1 人の記録（外すものを選んで、まとめるか削除する）。 */
function PersonRecord({ accountId, of, name, onDone, onClose }: { accountId: string; of: string; name: string; onDone: (r: CrmPersonErased) => void; onClose: () => void }) {
  const [record, setRecord] = useState<CrmPersonRecord | null>(null);
  const [off, setOff] = useState<ReadonlySet<string>>(new Set());
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api.crm.person(accountId, of).then((r) => { setRecord(r); setOff(new Set(r.items.filter((i) => i.doubt).map((i) => i.key))); })
      .catch((e) => setError(describeError(e, '読めませんでした')));
  }, [accountId, of]);
  const picked = useMemo(() => (record?.items ?? []).filter((i) => !off.has(i.key)), [record, off]);
  if (!record) return error ? <p className="error">{error}</p> : <p className="muted">読み込んでいます…</p>;
  const toggle = (key: string) => { setAsking(false); setOff((s) => { const n = new Set(s); if (!n.delete(key)) n.add(key); return n; }); };
  const run = (fn: () => Promise<unknown>, fail: string) => { setBusy(true); setError(null); fn().catch((e) => setError(describeError(e, fail))).finally(() => setBusy(false)); };
  const keys = picked.map((i) => i.key);
  return (
    <div className="card crm-stack crm-person">
      <strong>{[record.company, `${record.name || name}様`].filter(Boolean).join(' ')}</strong>
      {KINDS.map((kind) => {
        const list = record.items.filter((i) => i.kind === kind);
        return list.length > 0 && (
          <div key={kind}>
            <h5>{CRM_PERSON_ITEM_LABELS[kind]}（{list.length}）</h5>
            <ul>
              {list.map((i) => (
                <li key={i.key}>
                  <label>
                    <input type="checkbox" checked={!off.has(i.key)} disabled={busy} onChange={() => toggle(i.key)} />
                    <span>
                      <span className="small muted">{dateOf(i.on)} {i.account}</span> {i.text}
                      {i.doubt && <> <span className="badge warn">{i.doubt}</span></>}
                      {i.others.length > 0 && <> <span className="badge">ほかの人: {i.others.join('、')}</span></>}
                    </span>
                  </label>
                  {i.lines.length > 0 && <details><summary className="small">中身</summary><p className="small">{i.lines.join('\n')}</p></details>}
                </li>
              ))}
            </ul>
          </div>
        );
      })}
      {record.items.length === 0 && <p className="muted">記録は見つかりません。</p>}
      {record.elsewhere.length > 0 && <p className="small">見せる人に入っていないため、ここに出していないお客様: {record.elsewhere.join('、')}</p>}
      {asking ? (
        <>
          <p>
            {counts(KINDS.map((k) => ({ label: CRM_PERSON_ITEM_LABELS[k], count: picked.filter((i) => i.kind === k).length })))}を削除します。元に戻せません。
            {record.deals > 0 ? `商談 ${record.deals} 件は残し、名前だけを消します。` : ''}
            {record.whole && record.items.every((i) => i.doubt || !off.has(i.key)) ? 'お客様の記録もすべて削除します。' : ''}
            {record.kept.length > 0 ? `残すもの: ${counts(record.kept)}。` : ''}
          </p>
          <div className="row">
            <button className="btn danger small" disabled={busy}
              onClick={() => run(async () => onDone(await api.crm.erasePerson(accountId, of, keys)), '削除できませんでした')}>削除</button>
            <button className="btn ghost small" disabled={busy} onClick={() => setAsking(false)}>キャンセル</button>
          </div>
        </>
      ) : (
        <div className="row">
          <button className="btn small" disabled={busy || !keys.length} onClick={() => run(() => api.crm.personFile(accountId, of, keys), 'まとめられませんでした')}>この人の記録をまとめる</button>
          <button className="btn ghost small danger" disabled={busy || !keys.length} onClick={() => setAsking(true)}>この人の記録を削除</button>
          <button className="btn ghost small" disabled={busy} onClick={onClose}>閉じる</button>
        </div>
      )}
      {error && <p className="error">{error}</p>}
    </div>
  );
}

/** 残す期間を過ぎたお客様（管理者だけ）。選んで削除する。 */
export function CrmExpired({ onBack }: { onBack: () => void }) {
  const [list, setList] = useState<CrmExpiredAccount[] | null>(null);
  const [on, setOn] = useState<ReadonlySet<string>>(new Set());
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState('');
  const load = () => api.crm.expired().then((r) => setList(r.accounts)).catch((e) => setError(describeError(e, '読めませんでした')));
  useEffect(() => { void load(); }, []);
  const toggle = (id: string) => { setAsking(false); setOn((s) => { const n = new Set(s); if (!n.delete(id)) n.add(id); return n; }); };
  const erase = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await api.crm.eraseExpired([...on]);
      setDone(`${r.accounts} 件を削除しました${r.failed > 0 ? `（${r.failed} 件は削除できませんでした）` : ''}`);
      setOn(new Set());
      setAsking(false);
      await load();
    } catch (e) { setError(describeError(e, '削除できませんでした')); } finally { setBusy(false); }
  };
  return (
    <div className="crm-stack crm-expired">
      <BackButton label="お客様の一覧" onClick={onBack} />
      <h3>{CRM_KEEP_YEARS} 年たったお客様</h3>
      {done && <p role="status">{done}</p>}
      {list?.length === 0 && <p className="muted">ありません。</p>}
      {!list && !error && <p className="muted">読み込んでいます…</p>}
      {list && list.length > 0 && (
        <>
          <ul>
            {list.map((a) => (
              <li key={a.id}>
                <label>
                  <input type="checkbox" checked={on.has(a.id)} disabled={busy} onChange={() => toggle(a.id)} />
                  <span>{a.name} <span className="small muted">最後 {dateOf(a.lastOn)}{a.gone.length > 0 ? `　${counts(a.gone)}` : ''}{a.kept.length > 0 ? `　残すもの: ${counts(a.kept)}` : ''}</span></span>
                </label>
              </li>
            ))}
          </ul>
          {asking && <p>{on.size} 件のお客様を、名刺・問い合わせ・商談・出来事ごと削除します。元に戻せません。販売の書類と契約は残します。</p>}
          <div className="row">
            {asking
              ? <><button className="btn danger small" disabled={busy} onClick={() => void erase()}>削除</button><button className="btn ghost small" disabled={busy} onClick={() => setAsking(false)}>キャンセル</button></>
              : <button className="btn ghost small danger" disabled={!on.size} onClick={() => setAsking(true)}>削除</button>}
          </div>
        </>
      )}
      {error && <p className="error">{error}</p>}
    </div>
  );
}
