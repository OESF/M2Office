/**
 * @file 顧客管理の画面（仕様書 第60.10節）。お客様（今動くべき順の一覧と 1 件の経緯）・商談（段階ごと）・フォロー（次にやること）。
 *
 * 記録は AI とプログラムが付ける。人は秘書に話すか、お客様の画面の「書く」に打てば、AI が出来事・商談・次にやることに振り分ける。
 * 決まった値は欄でも入れられる（お客様・出来事・商談を足す、商談の値を直す。第60.10節）。項目を足す・並びを決める画面は作らない。
 * メールと予定を記録に使うかは、この画面を初めて開いたときに 1 度だけ聞く（第60.5.2節）。あとは秘書に言えば変えられる。
 * 説明文は常には出さない（原則 u11）。結果の知らせは押したボタンの横に出す（原則 u12）。
 * お客様ごとに見せる人を決められる（主な担当と会社の管理者。第60.18.2節）。見せる人に入っていない管理者には、名前と見せる人だけを出す。
 * ほかのお客様との関係（親会社・紹介してくれた先など）は、お客様の名前の下に 1 行で出す（第60.18.7節）。議事録は経緯の行から開いて読む。
 * フォローは「自分がやる」か、ほかの人に替えられる（第60.18.8節）。
 * 「商談」の上に売上の見込みを出し、そこから営業の振り返りを開く（crm-forecast.tsx。第60.18.3節・第60.18.4節）。
 * 会社の管理者には、本人の求めでまとめる・削除する「この人の記録」と、5 年たったお客様を出す（crm-person.tsx。第60.18.10節）。
 * 秘書が記録を直し終えたら読み直す（`changeKey`）。
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CRM_ACCOUNT_STATUS_LABELS, CRM_EVENT_KIND_LABELS, CRM_KEEP_YEARS, CRM_LIMITS, CRM_LOST_REASON_LABELS, CRM_MANUAL_EVENT_KINDS,
  type CrmAccount, type CrmAccountStatus, type CrmDeal, type CrmFollowup, type CrmLostReason, type CrmManualEventKind, type CrmRecordConsent, type CrmStageSet, type ProjectLinkedInfo,
} from '@m2office/shared';
import { api, describeError, type CrmAccountDetailView, type CrmAccountRow, type CrmAudienceChoices, type CrmOwnerTotal, type ScopeValue } from './api.js';
import { PAGE_SIZE, Pager } from './Pager.js';
import { BackButton } from './back-button.js';
import { Forecast, Review } from './crm-forecast.js';
import { CrmExpired, CrmPeople } from './crm-person.js';
import { Markdown } from './help.js';
import { SaveButton, useBriefNote } from './save.js';
import { ScopeEditor } from './Scope.js';

/** 画面のタブ。 */
export type CrmTab = 'accounts' | 'deals' | 'followups' | 'followups-all' | 'review' | 'expired';

const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const dayLabel = (d: string) => { const [, m, dd] = d.slice(0, 10).split('-'); return `${Number(m)}/${Number(dd)}`; };
const when = (iso: string) => new Date(iso).toLocaleDateString('ja-JP', { timeZone: 'Asia/Tokyo', year: 'numeric', month: 'numeric', day: 'numeric' });
const yen = (n: number | null, estimated = false) => (n === null ? '—' : `${n.toLocaleString('ja-JP')} 円${estimated ? '（推定）' : ''}`);
/** 件数と額の合計。額の分かるものが 1 つも無ければ、「0 円」とせず件数だけにする。 */
const countAndSum = (count: number, sum: number) => `${count} 件${sum > 0 ? `・${yen(sum)}` : ''}`;
/** 欄の数（空なら `null`。数でなければ `undefined`）。 */
const numberOf = (v: string): number | null | undefined => { const t = v.replace(/[,，円%％\s]/g, ''); if (!t) return null; const n = Number(t); return Number.isFinite(n) && n >= 0 ? n : undefined; };
const STATUS_BADGE: Record<CrmAccountStatus, string> = { prospect: 'badge warn', active: 'badge ok', dormant: 'badge', none: 'badge' };

type Note = { kind: 'ok' | 'error'; text: string } | null;
function NoteText({ note: given }: { note: Note }) {
  const note = useBriefNote(given);
  return note ? <span className={`inquiries-note is-${note.kind}`} role={note.kind === 'error' ? 'alert' : 'status'}>{note.text}</span> : null;
}

/**
 * 顧客管理の画面。
 *
 * @param tab 開いているタブ（`null` はお客様）
 * @param accountId 開いているお客様（無ければ一覧）
 * @param month 開いている営業の振り返りの月（`null` はいちばん新しい月）
 * @param onGo タブ・お客様・振り返りの月を開く
 * @param onOpenRun 業務の実行（フォローのメールの承認）を開く
 * @param changeKey 秘書が記録を直し終えるたびに変わる値。変わったら読み直す
 */
export function Crm({ tab, accountId, month = null, onGo, onOpenRun, changeKey = '' }: {
  tab: CrmTab | null; accountId: string | null;
  month?: string | null;
  onGo: (tab: CrmTab | null, accountId: string | null, month?: string) => void;
  onOpenRun: (runId: string) => void;
  changeKey?: string;
}) {
  const [overview, setOverview] = useState<{ me: string; consent: CrmRecordConsent; stages: CrmStageSet; users: { id: string; name: string }[]; expired: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [synced, setSynced] = useState(0);
  useEffect(() => {
    api.crm.overview().then(setOverview).catch((e) => setError(describeError(e, '読めませんでした')));
    // 開いたときに記録の元から束ね直す（1 分に 1 回まで）。終わったら一覧を読み直す
    api.crm.sync().then((r) => { if (r.accounts > 0 || r.events > 0 || r.deals > 0) setSynced((n) => n + 1); }).catch(() => undefined);
  }, []);
  const key = `${changeKey}|${synced}`;
  if (error) return <p className="error">{error}</p>;
  if (!overview) return <p className="muted">読み込んでいます…</p>;
  const all = tab === 'followups-all';
  const current = all ? 'followups' : tab ?? 'accounts';
  return (
    <div className="crm">
      {overview.consent === 'unasked' && <ConsentCard onAnswer={(c) => setOverview({ ...overview, consent: c })} />}
      {accountId
        ? <AccountView key={accountId} id={accountId} overview={overview} changeKey={key} onBack={() => onGo(null, null)} onOpen={(id) => onGo(null, id)} onOpenRun={onOpenRun} />
        : tab === 'review' ? <Review month={month} onMonth={(m) => onGo('review', null, m)} onBack={() => onGo('deals', null)} /> : tab === 'expired' ? <CrmExpired onBack={() => onGo(null, null)} /> : (
          <>
            <div className="segmented" role="tablist" aria-label="お客様">
              <button role="tab" aria-selected={current === 'accounts'} className={current === 'accounts' ? 'on' : ''} onClick={() => onGo(null, null)}>お客様</button>
              <button role="tab" aria-selected={current === 'deals'} className={current === 'deals' ? 'on' : ''} onClick={() => onGo('deals', null)}>商談</button>
              <button role="tab" aria-selected={current === 'followups'} className={current === 'followups' ? 'on' : ''} onClick={() => onGo('followups', null)}>フォロー</button>
            </div>
            {current === 'accounts' && <AccountList changeKey={key} users={overview.users} onOpen={(id) => onGo(null, id)} expired={overview.expired} onExpired={() => onGo('expired', null)} />}
            {current === 'deals' && <DealBoard changeKey={key} stages={overview.stages} onOpen={(id) => onGo(null, id)} onReview={() => onGo('review', null)} />}
            {current === 'followups' && <FollowupList key={String(all)} all={all} onAll={(v) => onGo(v ? 'followups-all' : 'followups', null)} me={overview.me} users={overview.users} changeKey={key} onOpen={(id) => onGo(null, id)} onOpenRun={onOpenRun} />}
          </>
        )}
    </div>
  );
}

/** メールと予定を記録に使うかを 1 度だけ聞く。 */
function ConsentCard({ onAnswer }: { onAnswer: (c: CrmRecordConsent) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const answer = (choice: 'yes' | 'no') => {
    setBusy(true);
    api.crm.setConsent(choice).then(() => onAnswer(choice)).catch((e) => setError(describeError(e, '残せませんでした'))).finally(() => setBusy(false));
  };
  return (
    <div className="card crm-consent">
      <p>お客様とのメールのやり取りと打ち合わせの予定を、会社のお客様の記録に一言で残しますか？</p>
      <div className="row">
        <button className="btn small" disabled={busy} onClick={() => answer('yes')}>残す</button>
        <button className="btn ghost small" disabled={busy} onClick={() => answer('no')}>残さない</button>
        {error && <span className="error">{error}</span>}
      </div>
    </div>
  );
}

/** お客様の一覧（今動くべき順）。 */
function AccountList({ changeKey, users, onOpen, expired, onExpired }: {
  changeKey: string; users: { id: string; name: string }[]; onOpen: (id: string) => void; expired: number; onExpired: () => void;
}) {
  const [rows, setRows] = useState<CrmAccountRow[] | null>(null);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(0);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState<CrmAccountStatus | ''>('');
  const [owner, setOwner] = useState('');
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { setPage(0); }, [q, status, owner]);
  const load = useCallback(() => {
    api.crm.accounts({ q: q.trim(), status, owner, offset: page * PAGE_SIZE })
      .then((r) => { setRows(r.accounts); setTotal(r.total); setError(null); })
      .catch((e) => setError(describeError(e, '読めませんでした')));
  }, [q, status, owner, page]);
  useEffect(() => { const t = setTimeout(load, q ? 250 : 0); return () => clearTimeout(t); }, [load, q, changeKey]);
  const t = today();
  return (
    <div className="crm-stack">
      <AddAccount onAdded={onOpen} />
      {expired > 0 && <div className="row"><button className="link" onClick={onExpired}>{CRM_KEEP_YEARS} 年たったお客様 {expired} 件</button></div>}
      <div className="row inquiries-filter">
        <select value={status} aria-label="状態" onChange={(e) => setStatus(e.target.value as CrmAccountStatus | '')}>
          <option value="">状態: すべて</option>
          {(Object.keys(CRM_ACCOUNT_STATUS_LABELS) as CrmAccountStatus[]).map((s) => <option key={s} value={s}>{CRM_ACCOUNT_STATUS_LABELS[s]}</option>)}
        </select>
        <select value={owner} aria-label="担当" onChange={(e) => setOwner(e.target.value)}>
          <option value="">担当: すべて</option>
          {users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
        </select>
        <input className="inquiries-search" value={q} placeholder="検索" aria-label="検索" onChange={(e) => setQ(e.target.value)} />
      </div>
      {error && <p className="error">{error}</p>}
      {rows && rows.length === 0 && <p className="muted">{q || status || owner ? '見つかりません。' : 'まだお客様の記録がありません。'}</p>}
      {rows && rows.length > 0 && <Pager page={page} total={total} onPage={setPage} />}
      {rows && rows.length > 0 && (
        <div className="table-scroll"><table className="table crm-list">
          <thead><tr><th>次にやること</th><th>お客様</th><th>状態</th><th>動いている商談</th><th>担当</th><th>最後</th></tr></thead>
          <tbody>
            {rows.map((a) => (
              <tr key={a.id} className="clickable" onClick={() => onOpen(a.id)}>
                <td className={a.nextFollowup && a.nextFollowup.dueOn < t ? 'crm-wrap inquiries-overdue' : 'crm-wrap'}>
                  {a.nextFollowup ? <><span className="small">{dayLabel(a.nextFollowup.dueOn)} </span>{a.nextFollowup.title}</> : <span className="muted">—</span>}
                </td>
                <td className="crm-wrap"><button className="link" onClick={(e) => { e.stopPropagation(); onOpen(a.id); }}>{a.name}</button></td>
                <td>{a.restricted ? <span className="badge">見せる人だけ</span> : <span className={STATUS_BADGE[a.status]}>{CRM_ACCOUNT_STATUS_LABELS[a.status]}</span>}</td>
                <td>{a.openDeals > 0 ? countAndSum(a.openDeals, a.openAmount) : <span className="muted">—</span>}</td>
                <td>{a.ownerName || <span className="muted">—</span>}</td>
                <td className="small">{a.lastEventAt ? when(a.lastEventAt) : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table></div>
      )}
    </div>
  );
}

/** お客様 1 件（経緯・商談・フォロー・まとめたお客様）。 */
function AccountView({ id, overview, changeKey, onBack, onOpen, onOpenRun }: {
  id: string; overview: { me: string; stages: CrmStageSet; users: { id: string; name: string }[] }; changeKey: string;
  onBack: () => void; onOpen: (id: string) => void; onOpenRun: (runId: string) => void;
}) {
  const [d, setD] = useState<CrmAccountDetailView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<Note>(null);
  const [busy, setBusy] = useState(false);
  const [mergeQ, setMergeQ] = useState('');
  const [mergeHits, setMergeHits] = useState<CrmAccountRow[]>([]);
  const [fTitle, setFTitle] = useState('');
  const [fDue, setFDue] = useState('');
  const [form, setForm] = useState<'name' | 'event' | 'deal' | 'audience' | null>(null);
  const load = useCallback(() => {
    api.crm.account(id).then((r) => { setD(r); setError(null); if (r.account.id !== id) onOpen(r.account.id); }).catch((e) => setError(describeError(e, '読めませんでした')));
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(load, [load, changeKey]);
  useEffect(() => {
    if (mergeQ.trim().length < 2) { setMergeHits([]); return; }
    const t = setTimeout(() => { api.crm.accounts({ q: mergeQ.trim() }).then((r) => setMergeHits(r.accounts.filter((a) => a.id !== id && !a.restricted).slice(0, 5))).catch(() => setMergeHits([])); }, 250);
    return () => clearTimeout(t);
  }, [mergeQ, id]);
  const act = async (fn: () => Promise<unknown>, ok: string, fail: string) => {
    setBusy(true);
    try { await fn(); setNote({ kind: 'ok', text: ok }); load(); } catch (e) { setNote({ kind: 'error', text: describeError(e, fail) }); } finally { setBusy(false); }
  };
  if (error) return <><BackButton label="お客様の一覧" onClick={onBack} /><p className="error">{error}</p></>;
  if (!d) return <p className="muted">読み込んでいます…</p>;
  const a = d.account;
  const viewers = d.audience.names.length > 0 ? d.audience.names.join('・') : '会社で共有';
  const audience = (
    <>
      {d.audience.canDecide
        ? <button className="btn ghost small crm-audience-button" aria-expanded={form === 'audience'} onClick={() => setForm(form === 'audience' ? null : 'audience')}>見せる人: {viewers}</button>
        : a.audience && <span className="small crm-audience-button">見せる人: {viewers}</span>}
    </>
  );
  const audienceForm = form === 'audience' && <AudienceForm key={JSON.stringify(a.audience)} account={a} users={overview.users} onSaved={load} />;
  if (d.restricted) {
    return (
      <div className="crm-stack crm-account">
        <BackButton label="お客様の一覧" onClick={onBack} />
        <div className="row crm-account-head"><h3>{a.name}</h3>{a.ownerName && <span className="small">担当 {a.ownerName}</span>}{audience}</div>
        {audienceForm}
        <p className="muted">中身は、見せる人だけが見られます。</p>
      </div>
    );
  }
  const open = d.followups.filter((f) => !f.doneAt);
  return (
    <div className="crm-stack crm-account">
      <BackButton label="お客様の一覧" onClick={onBack} />
      <div className="row crm-account-head">
        <h3>{a.name}</h3>
        <button className="btn ghost small" aria-expanded={form === 'name'} onClick={() => setForm(form === 'name' ? null : 'name')}>名前を直す</button>
        <select value={a.status} aria-label="状態" disabled={busy} onChange={(e) => void act(() => api.crm.updateAccount(a.id, { status: e.target.value as CrmAccountStatus }), '状態を変えました', '変えられませんでした')}>
          {(Object.keys(CRM_ACCOUNT_STATUS_LABELS) as CrmAccountStatus[]).map((s) => <option key={s} value={s}>{CRM_ACCOUNT_STATUS_LABELS[s]}</option>)}
        </select>
        <select value={a.ownerId} aria-label="担当" disabled={busy} onChange={(e) => void act(() => api.crm.updateAccount(a.id, { ownerId: e.target.value }), '担当を変えました', '変えられませんでした')}>
          <option value="">担当なし</option>
          {overview.users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
        </select>
        {audience}
        <NoteText note={note} />
      </div>
      {d.relations.length > 0 && (
        <div className="row small crm-relations">
          {d.relations.map((r) => <span key={r.id}>{r.label}: {r.accountId ? <button className="link" onClick={() => onOpen(r.accountId!)}>{r.name}</button> : r.name}</span>)}
        </div>
      )}
      {audienceForm}
      {form === 'name' && <RenameAccount name={a.name} onSave={(name) => act(async () => { await api.crm.updateAccount(a.id, { name }); setForm(null); }, '名前を直しました', '直せませんでした')} />}
      {a.summary && <p className="crm-summary">{a.summary}</p>}
      <WriteBox accountId={a.id} onDone={load} />
      <div className="row">
        <button className="btn ghost small" aria-expanded={form === 'event'} onClick={() => setForm(form === 'event' ? null : 'event')}>記録を足す</button>
        <button className="btn ghost small" aria-expanded={form === 'deal'} onClick={() => setForm(form === 'deal' ? null : 'deal')}>商談を足す</button>
      </div>
      {form === 'event' && <AddEvent accountId={a.id} onAdded={() => { setForm(null); load(); }} />}
      {form === 'deal' && <AddDeal accountId={a.id} onAdded={() => { setForm(null); load(); }} />}

      {open.length > 0 && (
        <section className="crm-stack">
          <h4>フォロー</h4>
          {open.map((f) => <FollowupRow key={f.id} f={f} me={overview.me} users={overview.users} onChanged={load} onOpenRun={onOpenRun} />)}
        </section>
      )}
      <div className="row crm-add-followup">
        <input value={fTitle} placeholder="次にやること" aria-label="次にやること" onChange={(e) => setFTitle(e.target.value)} />
        <input type="date" value={fDue} aria-label="期限" onChange={(e) => setFDue(e.target.value)} />
        <button className="btn ghost small" disabled={busy || !fTitle.trim() || !fDue}
          onClick={() => void act(async () => { await api.crm.addFollowup(a.id, { title: fTitle.trim(), dueOn: fDue }); setFTitle(''); setFDue(''); }, 'フォローを足しました', '足せませんでした')}>足す</button>
      </div>

      {d.deals.length > 0 && (
        <section className="crm-stack">
          <h4>商談</h4>
          {d.deals.map((deal) => <DealRow key={deal.id} deal={deal} stages={overview.stages} onChanged={load} project={d.projects?.[deal.id]} />)}
        </section>
      )}

      <section className="crm-stack">
        <h4>経緯</h4>
        {d.events.length === 0 && <p className="muted">まだ出来事がありません。</p>}
        <ul className="crm-timeline">
          {d.events.map((e) => (
            <li key={e.id}>
              <span className="small">{when(e.at)}</span> <span className="badge">{e.label}</span> {e.summary}
              {e.userName && <span className="small muted">（{e.userName}）</span>}
              {e.kind === 'minutes' && <MinutesText eventId={e.id} />}
            </li>
          ))}
        </ul>
      </section>

      <CrmPeople accountId={a.id} onChanged={load} onGone={onBack} />

      <section className="crm-stack crm-merge">
        <h4>同じ会社</h4>
        {d.merged.map((m) => (
          <div key={m.id} className="row">
            <span>{m.name}</span>
            <button className="btn ghost small" disabled={busy} onClick={() => void act(() => api.crm.separate(m.id), `${m.name}を分けました`, '分けられませんでした')}>別の会社</button>
          </div>
        ))}
        <input value={mergeQ} placeholder="まとめるお客様を検索" aria-label="まとめるお客様を検索" onChange={(e) => setMergeQ(e.target.value)} />
        {mergeHits.map((h) => (
          <div key={h.id} className="row">
            <span>{h.name}</span>
            <button className="btn ghost small" disabled={busy} onClick={() => void act(async () => { await api.crm.merge(h.id, a.id); setMergeQ(''); }, `${h.name}をまとめました`, 'まとめられませんでした')}>同じ会社</button>
          </div>
        ))}
      </section>
    </div>
  );
}

/** 見せる人を決める（会社で共有か、選んだグループと人だけ。主な担当はいつも見られる）。 */
function AudienceForm({ account, users, onSaved }: { account: CrmAccount & { ownerName: string }; users: { id: string; name: string }[]; onSaved: () => void }) {
  const saved: ScopeValue = account.audience ?? 'all';
  const [value, setValue] = useState<ScopeValue>(saved);
  const [choices, setChoices] = useState<CrmAudienceChoices | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { api.crm.audience(account.id).then(setChoices).catch((e) => setError(describeError(e, '読めませんでした'))); }, [account.id]);
  if (error) return <p className="error">{error}</p>;
  if (!choices) return null;
  const others = users.filter((u) => u.id !== account.ownerId).map((u) => ({ id: u.id, displayName: u.name }));
  return (
    <div className="card crm-stack crm-audience">
      <ScopeEditor value={value} onChange={setValue} options={{ groups: choices.groups, users: others }} allLabel="会社で共有" allowEmpty={account.ownerId !== ''} />
      {value !== 'all' && account.ownerName && <p className="small">主な担当の{account.ownerName}さんは、いつも見られます。</p>}
      {value !== 'all' && choices.elsewhere.length > 0 && (
        <p className="small">元の業務では、そこを使える人に見えます: {choices.elsewhere.map((x) => `${x.label} ${x.count} 件`).join('・')}</p>
      )}
      <div className="row">
        <SaveButton value={value} saved={saved} label="決める" fail="決められませんでした" className="btn small"
          disabled={value !== 'all' && !account.ownerId && value.groups.length === 0 && value.users.length === 0}
          run={() => api.crm.setAudience(account.id, value === 'all' ? null : value)}
          done={(r) => { setTimeout(onSaved, 1500); return r.moved > 0 ? `決めました。フォロー ${r.moved} 件を主な担当に移しました` : '決めました'; }} />
      </div>
    </div>
  );
}

/** 商談 1 件（段階・額・時期・確度・結び）。 */
function DealRow({ deal, stages, onChanged, onOpen, project }: { deal: CrmDeal; stages: CrmStageSet; onChanged: () => void; onOpen?: () => void; project?: ProjectLinkedInfo }) {
  const [note, setNote] = useState<Note>(null);
  const [busy, setBusy] = useState(false);
  const [lost, setLost] = useState<CrmLostReason | ''>('');
  const [editing, setEditing] = useState(false);
  const save = (patch: Parameters<typeof api.crm.updateDeal>[1], ok: string) => {
    setBusy(true);
    api.crm.updateDeal(deal.id, patch).then(() => { setNote({ kind: 'ok', text: ok }); setEditing(false); onChanged(); })
      .catch((e) => setNote({ kind: 'error', text: describeError(e, '直せませんでした') })).finally(() => setBusy(false));
  };
  return (
    <div className="card crm-deal">
      {onOpen ? <button className="link crm-deal-account" onClick={onOpen}>{deal.accountName}</button> : null}
      <div className="row crm-deal-head">
        <strong>{deal.title}</strong>
        <select value={deal.stage} aria-label="段階" disabled={busy || deal.outcome !== null} onChange={(e) => save({ stage: e.target.value }, '段階を変えました')}>
          {stages.stages.map((s) => <option key={s.key} value={s.key}>{s.name}</option>)}
        </select>
        <button className="btn ghost small" aria-expanded={editing} onClick={() => setEditing(!editing)}>直す</button>
        <NoteText note={note} />
      </div>
      {editing && <EditDeal deal={deal} busy={busy} onSave={(patch) => save(patch, '商談を直しました')} />}
      {project && (
        <div className="row small crm-deal-project">
          <a className="link" href={`/projects/${encodeURIComponent(project.projectId)}`}>{project.name}</a>
          <span>進み {project.progress}%</span>
          <span>終わる見込み {project.forecastEnd ? dayLabel(project.forecastEnd) : '未定'}</span>
          {project.dueOn && <span>期日 {dayLabel(project.dueOn)}</span>}
        </div>
      )}
      <div className="row small">
        <span>見込み {yen(deal.amount, deal.amountEstimated)}</span>
        <span title={deal.probabilityBasis}>確度 {deal.probability}%</span>
        {deal.expectedOn && <span>時期 {dayLabel(deal.expectedOn)}</span>}
        {deal.ownerName && <span>担当 {deal.ownerName}</span>}
        {deal.outcome === 'lost' && <span>理由 {deal.lostReason ? CRM_LOST_REASON_LABELS[deal.lostReason] : '不明'}{deal.competitor ? `（${deal.competitor}）` : ''}</span>}
        {deal.outcome === null && deal.competitor && <span>競合 {deal.competitor}</span>}
      </div>
      {deal.nextStep && deal.outcome === null && <p className="small">次の一手: {deal.nextStep}</p>}
      {deal.outcome === null && (
        <div className="row">
          <button className="btn ghost small" disabled={busy} onClick={() => save({ outcome: 'won' }, 'まとまったにしました')}>まとまった</button>
          <select value={lost} aria-label="まとまらなかった理由" disabled={busy} onChange={(e) => setLost(e.target.value as CrmLostReason | '')}>
            <option value="">まとまらなかった…</option>
            {(Object.keys(CRM_LOST_REASON_LABELS) as CrmLostReason[]).map((r) => <option key={r} value={r}>{CRM_LOST_REASON_LABELS[r]}</option>)}
          </select>
          {lost && <button className="btn ghost small" disabled={busy} onClick={() => save({ outcome: 'lost', lostReason: lost }, 'まとまらなかったにしました')}>決める</button>}
        </div>
      )}
    </div>
  );
}

/** お客様を手で足す（同じ名前のお客様がいれば、それを開く）。 */
function AddAccount({ onAdded }: { onAdded: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [kind, setKind] = useState<'company' | 'person'>('company');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<Note>(null);
  if (!open) return <div className="row"><button className="btn ghost small" onClick={() => setOpen(true)}>お客様を足す</button></div>;
  const add = () => {
    setBusy(true);
    api.crm.addAccount({ name: name.trim(), kind }).then((r) => onAdded(r.id))
      .catch((e) => setNote({ kind: 'error', text: describeError(e, '足せませんでした') })).finally(() => setBusy(false));
  };
  return (
    <div className="row crm-form">
      <input value={name} placeholder="会社の名前か、個人の名前" aria-label="お客様の名前" maxLength={CRM_LIMITS.nameChars} autoFocus
        onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && name.trim() && !e.nativeEvent.isComposing) add(); }} />
      <select value={kind} aria-label="会社か個人" onChange={(e) => setKind(e.target.value as 'company' | 'person')}>
        <option value="company">会社</option>
        <option value="person">個人</option>
      </select>
      <button className="btn small" disabled={busy || !name.trim()} onClick={add}>足す</button>
      <button className="btn ghost small" disabled={busy} onClick={() => { setOpen(false); setName(''); }}>キャンセル</button>
      <NoteText note={note} />
    </div>
  );
}

/** お客様の名前を直す。 */
function RenameAccount({ name: current, onSave }: { name: string; onSave: (name: string) => void }) {
  const [name, setName] = useState(current);
  const changed = name.trim() !== '' && name.trim() !== current;
  return (
    <div className="row crm-form">
      <input value={name} aria-label="お客様の名前" maxLength={CRM_LIMITS.nameChars} onChange={(e) => setName(e.target.value)} />
      <button className="btn small" disabled={!changed} onClick={() => onSave(name.trim())}>保存</button>
    </div>
  );
}

/** 「書く」欄。打った一言を AI が出来事・商談・次にやることに振り分ける。 */
function WriteBox({ accountId, onDone }: { accountId: string; onDone: () => void }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<Note>(null);
  const write = () => {
    setBusy(true);
    api.crm.write(accountId, text).then((r) => {
      setText('');
      setNote({ kind: 'ok', text: r.read ? `${r.done.join('・')}に入れました` : 'AI が使えないため、メモとして残しました' });
      onDone();
    }).catch((e) => setNote({ kind: 'error', text: describeError(e, '書けませんでした') })).finally(() => setBusy(false));
  };
  return (
    <div className="crm-stack crm-write">
      <textarea value={text} rows={3} maxLength={CRM_LIMITS.writeChars} aria-label="書く" placeholder="例: 今日訪問。来月に予算が決まる。見積は 50 万円くらい"
        onChange={(e) => setText(e.target.value)} />
      <div className="row">
        <button className="btn small" disabled={busy || !text.trim()} onClick={write}>{busy ? '読み取っています…' : '書く'}</button>
        <NoteText note={note} />
      </div>
    </div>
  );
}

/** 出来事を手で足す（訪問した・電話した・打ち合わせ・話した・メモ）。 */
function AddEvent({ accountId, onAdded }: { accountId: string; onAdded: () => void }) {
  const [kind, setKind] = useState<CrmManualEventKind>('visited');
  const [on, setOn] = useState(today());
  const [summary, setSummary] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<Note>(null);
  const add = () => {
    setBusy(true);
    api.crm.addEvent(accountId, { kind, on, summary: summary.trim() }).then(onAdded)
      .catch((e) => setNote({ kind: 'error', text: describeError(e, '足せませんでした') })).finally(() => setBusy(false));
  };
  return (
    <div className="row crm-form">
      <select value={kind} aria-label="種類" onChange={(e) => setKind(e.target.value as CrmManualEventKind)}>
        {CRM_MANUAL_EVENT_KINDS.map((k) => <option key={k} value={k}>{CRM_EVENT_KIND_LABELS[k]}</option>)}
      </select>
      <input type="date" value={on} aria-label="日付" onChange={(e) => setOn(e.target.value)} />
      <input value={summary} placeholder="一言" aria-label="一言" maxLength={CRM_LIMITS.noteChars} onChange={(e) => setSummary(e.target.value)} />
      <button className="btn small" disabled={busy || !summary.trim() || !on} onClick={add}>足す</button>
      <NoteText note={note} />
    </div>
  );
}

/** 商談を手で足す。 */
function AddDeal({ accountId, onAdded }: { accountId: string; onAdded: () => void }) {
  const [title, setTitle] = useState('');
  const [amount, setAmount] = useState('');
  const [expectedOn, setExpectedOn] = useState('');
  const [probability, setProbability] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<Note>(null);
  const amountN = numberOf(amount);
  const probN = numberOf(probability);
  const bad = amountN === undefined || probN === undefined || (probN !== null && probN > 100);
  const add = () => {
    setBusy(true);
    api.crm.addDeal(accountId, { title: title.trim(), amount: amountN ?? null, expectedOn: expectedOn || null, probability: probN ?? null }).then(onAdded)
      .catch((e) => setNote({ kind: 'error', text: describeError(e, '足せませんでした') })).finally(() => setBusy(false));
  };
  return (
    <div className="row crm-form">
      <input value={title} placeholder="商談の題名" aria-label="商談の題名" maxLength={CRM_LIMITS.titleChars} onChange={(e) => setTitle(e.target.value)} />
      <DealFields amount={amount} expectedOn={expectedOn} probability={probability} onAmount={setAmount} onExpectedOn={setExpectedOn} onProbability={setProbability} />
      <button className="btn small" disabled={busy || !title.trim() || bad} onClick={add}>足す</button>
      <NoteText note={note} />
    </div>
  );
}

/** 商談の見込みの額・時期・確度の欄。 */
function DealFields(p: { amount: string; expectedOn: string; probability: string; onAmount: (v: string) => void; onExpectedOn: (v: string) => void; onProbability: (v: string) => void }) {
  return (
    <>
      <label className="crm-field"><span className="small">見込みの額（円）</span><input value={p.amount} inputMode="numeric" aria-label="見込みの額（円）" onChange={(e) => p.onAmount(e.target.value)} /></label>
      <label className="crm-field"><span className="small">時期</span><input type="date" value={p.expectedOn} aria-label="時期" onChange={(e) => p.onExpectedOn(e.target.value)} /></label>
      <label className="crm-field"><span className="small">確度（%）</span><input value={p.probability} inputMode="numeric" aria-label="確度（%）" onChange={(e) => p.onProbability(e.target.value)} /></label>
    </>
  );
}

/** 商談の題名・見込みの額・時期・確度を直す（直したところがあるときだけ保存できる）。 */
function EditDeal({ deal, busy, onSave }: { deal: CrmDeal; busy: boolean; onSave: (patch: Parameters<typeof api.crm.updateDeal>[1]) => void }) {
  const [title, setTitle] = useState(deal.title);
  const [amount, setAmount] = useState(deal.amount === null ? '' : String(deal.amount));
  const [expectedOn, setExpectedOn] = useState(deal.expectedOn ?? '');
  const [probability, setProbability] = useState(String(deal.probability));
  const amountN = numberOf(amount);
  const probN = numberOf(probability);
  const bad = !title.trim() || amountN === undefined || probN === undefined || probN === null || probN > 100;
  const patch: Parameters<typeof api.crm.updateDeal>[1] = {
    ...(title.trim() !== deal.title ? { title: title.trim() } : {}),
    ...(amountN !== undefined && amountN !== deal.amount ? { amount: amountN } : {}),
    ...((expectedOn || null) !== deal.expectedOn ? { expectedOn: expectedOn || null } : {}),
    ...(probN !== undefined && probN !== null && probN !== deal.probability ? { probability: probN } : {}),
  };
  return (
    <div className="row crm-form">
      <input value={title} aria-label="商談の題名" maxLength={CRM_LIMITS.titleChars} onChange={(e) => setTitle(e.target.value)} />
      <DealFields amount={amount} expectedOn={expectedOn} probability={probability} onAmount={setAmount} onExpectedOn={setExpectedOn} onProbability={setProbability} />
      <button className="btn small" disabled={busy || bad || Object.keys(patch).length === 0} onClick={() => onSave(patch)}>保存</button>
    </div>
  );
}

/** 商談（売上の見込み・段階ごと）と担当ごとの数。 */
function DealBoard({ changeKey, stages, onOpen, onReview }: { changeKey: string; stages: CrmStageSet; onOpen: (accountId: string) => void; onReview: () => void }) {
  const [saved, setSaved] = useState(0);
  const [deals, setDeals] = useState<CrmDeal[] | null>(null);
  const [owners, setOwners] = useState<CrmOwnerTotal[]>([]);
  const [projects, setProjects] = useState<Record<string, ProjectLinkedInfo>>({});
  const [stageSet, setStageSet] = useState(stages);
  const [closed, setClosed] = useState(false);
  const [partial, setPartial] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    api.crm.deals(closed ? undefined : true).then((r) => { setDeals(r.deals); setOwners(r.owners); setProjects(r.projects ?? {}); setStageSet(r.stages); setPartial(r.partial); setError(null); })
      .catch((e) => setError(describeError(e, '読めませんでした')));
  }, [closed]);
  useEffect(load, [load, changeKey]);
  const groups = useMemo(() => stageSet.stages
    .filter((s) => closed || (s.role !== 'won' && s.role !== 'lost'))
    .map((s) => ({ stage: s, deals: (deals ?? []).filter((d) => d.stage === s.key) })), [stageSet, deals, closed]);
  return (
    <div className="crm-stack">
      <Forecast changeKey={`${changeKey}|${saved}`} onOpen={onOpen} onReview={onReview} />
      <div className="row inquiries-filter">
        <button className={closed ? 'btn ghost small' : 'btn small'} onClick={() => setClosed(false)}>動いている</button>
        <button className={closed ? 'btn small' : 'btn ghost small'} onClick={() => setClosed(true)}>すべて</button>
        {partial && <span className="small muted">見られる商談だけの合計</span>}
      </div>
      {error && <p className="error">{error}</p>}
      {deals && deals.length === 0 && <p className="muted">商談はまだありません。</p>}
      {deals && deals.length > 0 && groups.filter((g) => g.deals.length > 0).map((g) => (
        <section key={g.stage.key} className="crm-stack">
          <h4>{g.stage.name}<span className="small muted">　{countAndSum(g.deals.length, g.deals.reduce((n, d) => n + (d.amount ?? 0), 0))}</span></h4>
          {g.deals.map((d) => <DealRow key={d.id} deal={d} stages={stageSet} onChanged={() => { load(); setSaved((n) => n + 1); }} onOpen={() => onOpen(d.accountId)} project={projects[d.id]} />)}
        </section>
      ))}
      {owners.length > 0 && (
        <div className="table-scroll"><table className="table crm-owners">
          <thead><tr><th>担当</th><th>動いている商談</th><th>見込み</th><th>この 90 日にまとまった</th></tr></thead>
          <tbody>
            {owners.map((o) => <tr key={o.ownerId || 'none'}><td>{o.ownerName}</td><td>{o.open} 件</td><td>{o.openAmount > 0 ? yen(o.openAmount) : <span className="muted">—</span>}</td><td>{countAndSum(o.won90, o.wonAmount90)}</td></tr>)}
          </tbody>
        </table></div>
      )}
    </div>
  );
}

/** 経緯の議事録を、その場で開いて読む。 */
function MinutesText({ eventId }: { eventId: string }) {
  const [body, setBody] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const toggle = () => {
    setOpen(!open);
    if (!open && body === null) api.crm.minutes(eventId).then((m) => { setBody(m.body); setError(null); }).catch((e) => setError(describeError(e, '読めませんでした')));
  };
  return (
    <>
      {' '}<button className="link small" aria-expanded={open} onClick={toggle}>{open ? '閉じる' : '議事録を読む'}</button>
      {open && error && <p className="error">{error}</p>}
      {open && body !== null && <div className="card md crm-minutes"><Markdown text={body} lineBreaks /></div>}
    </>
  );
}

/** フォロー 1 件（済んだ・要らない・メールを書く・担当を替える）。 */
function FollowupRow({ f, me, users, onChanged, onOpenRun, onOpen }: { f: CrmFollowup; me: string; users: { id: string; name: string }[]; onChanged: () => void; onOpenRun: (runId: string) => void; onOpen?: () => void }) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<Note>(null);
  const run = (fn: () => Promise<unknown>) => {
    setBusy(true);
    fn().then(onChanged).catch((e) => setNote({ kind: 'error', text: describeError(e, 'できませんでした') })).finally(() => setBusy(false));
  };
  const overdue = f.dueOn < today();
  return (
    <div className="card crm-followup">
      <div className="row">
        <span className={overdue ? 'inquiries-overdue small' : 'small'}>{dayLabel(f.dueOn)}</span>
        {onOpen && <button className="link" onClick={onOpen}>{f.accountName}</button>}
        <strong>{f.title}</strong>
        <select className="small" value={f.ownerId} aria-label="フォローの担当" disabled={busy} onChange={(e) => run(() => api.crm.assign(f.id, e.target.value))}>
          {!users.some((u) => u.id === f.ownerId) && <option value={f.ownerId}>{f.ownerName || '担当なし'}</option>}
          {users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
        </select>
      </div>
      {f.reason && <p className="small">{f.reason}</p>}
      <div className="row">
        {f.needsContact && (
          <button className="btn small" disabled={busy} onClick={() => run(async () => { const r = await api.crm.mail(f.id); onOpenRun(r.runId); })}>メールを書く</button>
        )}
        <button className="btn ghost small" disabled={busy} onClick={() => run(() => api.crm.finish(f.id))}>済んだ</button>
        <button className="btn ghost small" disabled={busy} onClick={() => run(() => api.crm.finish(f.id, true))}>要らない</button>
        {f.ownerId !== me && <button className="btn ghost small" disabled={busy} onClick={() => run(() => api.crm.assign(f.id))}>自分がやる</button>}
        <NoteText note={note} />
      </div>
    </div>
  );
}

/** フォローの一覧（自分のもの。全員のものにも切り替えられる）。 */
function FollowupList({ all, onAll, me, users, changeKey, onOpen, onOpenRun }: { all: boolean; onAll: (all: boolean) => void; me: string; users: { id: string; name: string }[]; changeKey: string; onOpen: (accountId: string) => void; onOpenRun: (runId: string) => void }) {
  const [list, setList] = useState<CrmFollowup[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    api.crm.followups({ all }).then((r) => { setList(r.followups); setError(null); }).catch((e) => setError(describeError(e, '読めませんでした')));
  }, [all]);
  useEffect(load, [load, changeKey]);
  return (
    <div className="crm-stack">
      <div className="row inquiries-filter">
        <button className={all ? 'btn ghost small' : 'btn small'} onClick={() => onAll(false)}>自分</button>
        <button className={all ? 'btn small' : 'btn ghost small'} onClick={() => onAll(true)}>全員</button>
      </div>
      {error && <p className="error">{error}</p>}
      {list && list.length === 0 && <p className="muted">いまやることはありません。</p>}
      {list?.map((f) => <FollowupRow key={f.id} f={f} me={me} users={users} onChanged={load} onOpenRun={onOpenRun} onOpen={() => onOpen(f.accountId)} />)}
    </div>
  );
}
