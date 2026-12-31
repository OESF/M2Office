/**
 * @file AI の受付の画面（仕様書 第56.15節）。来訪の予定（日ごと。入れる・直す・消す・QR を見る・来たことを知らせる）・
 * 約束の無い来訪を知らせる・来訪の記録（探す・いま社内にいるお客様・CSV で書き出す）・振り返り（ReceptionSummary.tsx）・
 * 設定（受付の担当だけ。代わりの人・案内・受付係・帰るときの受付・記録を残す日数・掲示の PDF）。
 * 知らせから開く返事の画面（`/reception/checkins/:id`。スマホで押しやすい大きなボタン）と、
 * 来訪者が QR のアドレスをスマホで開いたページ（`/r/:token`。ログインなし）もここに置く。
 *
 * 説明文は常に出さない（原則 u11）。分からなければ秘書に聞けばよい。
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  RECEPTION_DRAWING_ISSUE_LABELS, RECEPTION_LIMITS, RECEPTION_OUTCOME_LABELS, RECEPTION_PURPOSE_LABELS, RECEPTION_RESPONSE_LABELS, RECEPTION_SOURCE_LABELS, RECEPTIONIST_IMAGE, RECEPTIONIST_PRESETS, RECEPTION_LANGUAGE_LABELS, VOICE_CHOICES, receptionistOf,
  RECEPTION_DEVICE_ROLE_LABELS, type ReceptionCheckinView, type ReceptionDevice, type ReceptionDeviceRole, type ReceptionLanguage, type ReceptionPurpose, type ReceptionResponseKind, type ReceptionSettings, type ReceptionVisitView,
} from '@m2office/shared';
import { api, describeError } from './api.js';
import { PAGE_SIZE, Pager } from './Pager.js';
import { ReceptionSummaryView } from './ReceptionSummary.js';
import { ReceptionistSample } from './Receptionist.js';
import { receptionImageOf } from './reception-image.js';
import { copyText } from './clipboard.js';
import { VoiceTest } from './VoiceTest.js';
import { SaveButton, useBriefNote } from './save.js';

const JST = 9 * 3_600_000;
/** 日本時間の日付（YYYY-MM-DD）。 */
const dayOf = (d: string | number | Date) => new Date(new Date(d).getTime() + JST).toISOString().slice(0, 10);
/** 日本時間の時刻（HH:MM）。 */
const timeOf = (iso: string) => new Date(Date.parse(iso) + JST).toISOString().slice(11, 16);
const shift = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const WEEK = '日月火水木金土';
const dayLabel = (date: string) => `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}（${WEEK[new Date(`${date}T00:00:00Z`).getUTCDay()]}）`;
const whenLabel = (iso: string) => `${dayLabel(dayOf(iso))} ${timeOf(iso)}`;
const visitorOf = (company: string, name: string) => [company, name ? `${name} 様` : ''].filter(Boolean).join(' ') || 'お客様';

type Note = { kind: 'ok' | 'error'; text: string } | null;
function NoteText({ note: given }: { note: Note }) {
  const note = useBriefNote(given);
  return note ? <p className={`rcp-note is-${note.kind}`} role={note.kind === 'error' ? 'alert' : 'status'}>{note.text}</p> : null;
}

type Person = { id: string; name: string };
type Overview = { desk: boolean; settings: ReceptionSettings | null; farewell: boolean; people: Person[]; fallback: Person[]; me: string };

/** 受付の画面。 */
export function Reception({ tab, onTab, onOpenCheckin, changeKey }: {
  tab: string | null;
  onTab: (tab: string | null) => void;
  onOpenCheckin: (id: string) => void;
  /** 秘書が受付を扱い終えるたびに変わる値。変わったら読み直す。 */
  changeKey: string;
}) {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    api.reception.overview().then((r) => { setOverview(r); setError(null); }).catch((e) => setError(describeError(e, '読めませんでした')));
  }, []);
  useEffect(load, [load]);

  if (error) return <p className="error">{error}</p>;
  if (!overview) return <p className="muted">読み込み中…</p>;
  const current = tab === 'records' || tab === 'summary' || (tab === 'settings' && overview.desk) ? tab : 'visits';
  return (
    <div className="rcp">
      <div className="rcp-tabs" role="tablist">
        <button role="tab" aria-selected={current === 'visits'} className={current === 'visits' ? 'on' : ''} onClick={() => onTab(null)}>来訪の予定</button>
        <button role="tab" aria-selected={current === 'records'} className={current === 'records' ? 'on' : ''} onClick={() => onTab('records')}>来訪の記録</button>
        <button role="tab" aria-selected={current === 'summary'} className={current === 'summary' ? 'on' : ''} onClick={() => onTab('summary')}>振り返り</button>
        {overview.desk && <button role="tab" aria-selected={current === 'settings'} className={current === 'settings' ? 'on' : ''} onClick={() => onTab('settings')}>設定</button>}
      </div>
      {current === 'visits' && <Visits overview={overview} changeKey={changeKey} onOpenCheckin={onOpenCheckin} />}
      {current === 'records' && <Records onOpen={onOpenCheckin} changeKey={changeKey} farewell={overview.farewell} />}
      {current === 'summary' && <ReceptionSummaryView />}
      {current === 'settings' && overview.settings && (
        <>
          <Devices />
          <Settings overview={overview} onSaved={load} />
        </>
      )}
    </div>
  );
}

/** 予定の欄の値。 */
interface Draft {
  id: string | null; date: string; time: string; visitorCompany: string; visitorName: string; visitorEmail: string;
  partySize: string; hostUserIds: string[]; instruction: string;
}

/** 来訪の予定（日ごと）と、約束の無い来訪を知らせる欄。 */
function Visits({ overview, changeKey, onOpenCheckin }: { overview: Overview; changeKey: string; onOpenCheckin: (id: string) => void }) {
  const [date, setDate] = useState(() => dayOf(new Date()));
  const [visits, setVisits] = useState<ReceptionVisitView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<Note>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [walkIn, setWalkIn] = useState(false);

  const load = useCallback(() => {
    api.reception.visits(new Date(`${date}T00:00:00+09:00`).toISOString(), new Date(`${shift(date, 1)}T00:00:00+09:00`).toISOString())
      .then((r) => { setVisits(r.visits); setError(null); })
      .catch((e) => setError(describeError(e, '読めませんでした')));
  }, [date]);
  useEffect(load, [load]);
  useEffect(() => { if (changeKey) load(); }, [changeKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const blank = (): Draft => ({ id: null, date, time: '10:00', visitorCompany: '', visitorName: '', visitorEmail: '', partySize: '1', hostUserIds: [overview.me], instruction: '' });
  const edit = (v: ReceptionVisitView): Draft => ({
    id: v.id, date: dayOf(v.startAt), time: timeOf(v.startAt), visitorCompany: v.visitorCompany, visitorName: v.visitorName, visitorEmail: v.visitorEmail,
    partySize: String(v.partySize), hostUserIds: v.hostUserIds, instruction: v.instruction,
  });
  const arrived = async (v: ReceptionVisitView) => {
    try {
      const r = await api.reception.checkIn({ visitId: v.id });
      setNote({ kind: 'ok', text: r.notified.length > 0 ? `${v.hostNames.join('・')}に知らせました。` : '知らせを切っている人だけでした。' });
      load();
    } catch (e) { setNote({ kind: 'error', text: describeError(e, '知らせられませんでした') }); }
  };
  const remove = async (v: ReceptionVisitView) => {
    try { await api.reception.removeVisit(v.id); setNote({ kind: 'ok', text: '予定を削除しました。' }); load(); } catch (e) { setNote({ kind: 'error', text: describeError(e, '削除できませんでした') }); }
  };

  return (
    <div className="rcp-visits">
      <div className="row wrap rcp-bar">
        <button className="btn ghost small" aria-label="前の日" onClick={() => setDate(shift(date, -1))}>‹</button>
        <input type="date" value={date} aria-label="日付" onChange={(e) => e.target.value && setDate(e.target.value)} />
        <button className="btn ghost small" aria-label="次の日" onClick={() => setDate(shift(date, 1))}>›</button>
        <button className="btn ghost small" onClick={() => setDate(dayOf(new Date()))}>今日</button>
        <span className="grow" />
        <button className="btn small" onClick={() => { setWalkIn(false); setDraft(blank()); }}>予定を入れる</button>
        <button className="btn ghost small" onClick={() => { setDraft(null); setWalkIn(!walkIn); }}>約束の無い来訪を知らせる</button>
      </div>
      <NoteText note={note} />
      {draft && <VisitForm draft={draft} people={overview.people} onCancel={() => setDraft(null)} onSaved={(text) => { setDraft(null); setNote({ kind: 'ok', text }); load(); }} />}
      {walkIn && <WalkInForm people={overview.people} onCancel={() => setWalkIn(false)} onDone={(text, id) => { setWalkIn(false); setNote({ kind: 'ok', text }); if (id) onOpenCheckin(id); }} />}
      {error && <p className="error">{error}</p>}
      {visits && visits.length === 0 && <p className="muted">{dayLabel(date)}の来訪の予定はありません。</p>}
      {visits && visits.length > 0 && (
        <ul className="rcp-list">
          {visits.map((v) => (
            <li key={v.id} className={`rcp-visit is-${v.status}`}>
              <div className="rcp-time">{timeOf(v.startAt)}</div>
              <div className="rcp-main">
                <div className="rcp-who">{visitorOf(v.visitorCompany, v.visitorName)}{v.partySize > 1 && <span className="muted">（{v.partySize} 人）</span>}</div>
                <div className="small muted">
                  {v.hostNames.join('・')}
                  {v.instruction && <> ・ {v.instruction}</>}
                  {v.source === 'calendar' && <> ・ {RECEPTION_SOURCE_LABELS.calendar}{v.note && `「${v.note}」`}</>}
                </div>
              </div>
              <div className="rcp-state">
                {v.checkinId && v.outcome
                  ? <button className="link" onClick={() => onOpenCheckin(v.checkinId!)}>{RECEPTION_OUTCOME_LABELS[v.outcome]}</button>
                  : v.status === 'arrived' ? <span className="badge">来た</span> : <span className="small muted">番号 {v.code}</span>}
              </div>
              <div className="rcp-actions row wrap">
                {v.status === 'expected' && <button className="btn small" onClick={() => void arrived(v)}>来たことを知らせる</button>}
                <button className="btn ghost small" onClick={() => setQr(qr === v.id ? null : v.id)}>QR</button>
                <button className="btn ghost small" onClick={() => { setWalkIn(false); setDraft(edit(v)); }}>直す</button>
                <button className="btn ghost small" onClick={() => void remove(v)}>削除</button>
              </div>
              {qr === v.id && <InviteQr visitId={v.id} />}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** 予定の QR と受付の番号（来訪者に見せる・招待のメールに貼る）。 */
function InviteQr({ visitId }: { visitId: string }) {
  const [data, setData] = useState<{ url: string; code: string; img: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    let img = '';
    Promise.all([api.reception.invite(visitId), api.reception.qr(visitId)])
      .then(([r, blob]) => {
        img = blob ? URL.createObjectURL(blob) : '';
        setData({ url: r.url, code: r.code, img });
      })
      .catch((e) => setError(describeError(e, 'QR を読めませんでした')));
    return () => { if (img) URL.revokeObjectURL(img); };
  }, [visitId]);
  if (error) return <p className="error">{error}</p>;
  if (!data) return <p className="muted">読み込み中…</p>;
  const copy = () => {
    navigator.clipboard.writeText(data.url).then(() => setCopied(true)).catch(() => setCopied(false));
  };
  return (
    <div className="rcp-qr">
      {data.img && <img src={data.img} alt="受付の QR" width={160} height={160} />}
      <div>
        <div className="rcp-code" aria-label="受付の番号">{data.code}</div>
        <div className="row wrap">
          <input readOnly value={data.url} aria-label="QR のアドレス" onFocus={(e) => e.target.select()} />
          <button className="btn ghost small" onClick={copy}>{copied ? 'コピーしました' : 'コピー'}</button>
        </div>
      </div>
    </div>
  );
}

/** 相手（社内の人）を選ぶ欄。 */
function HostPicker({ people, value, onChange, max = RECEPTION_LIMITS.hostMax }: { people: Person[]; value: string[]; onChange: (ids: string[]) => void; max?: number }) {
  const rest = people.filter((p) => !value.includes(p.id));
  return (
    <div className="rcp-hosts row wrap">
      {value.map((id) => (
        <span key={id} className="chip">
          {people.find((p) => p.id === id)?.name ?? id}
          <button className="link" aria-label="外す" onClick={() => onChange(value.filter((x) => x !== id))}>×</button>
        </span>
      ))}
      {value.length < max && rest.length > 0 && (
        <select value="" aria-label="相手を足す" onChange={(e) => e.target.value && onChange([...value, e.target.value])}>
          <option value="">足す…</option>
          {rest.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      )}
    </div>
  );
}

/** 予定を入れる・直す欄。 */
function VisitForm({ draft, people, onCancel, onSaved }: { draft: Draft; people: Person[]; onCancel: () => void; onSaved: (text: string) => void }) {
  const [v, setV] = useState(draft);
  const [note, setNote] = useState<Note>(null);
  useEffect(() => setV(draft), [draft]);
  const set = (p: Partial<Draft>) => setV({ ...v, ...p });
  const save = async () => {
    const input = {
      startAt: new Date(`${v.date}T${v.time}:00+09:00`).toISOString(), visitorCompany: v.visitorCompany, visitorName: v.visitorName,
      visitorEmail: v.visitorEmail, partySize: Number(v.partySize) || 1, hostUserIds: v.hostUserIds, instruction: v.instruction,
    };
    try {
      if (v.id) await api.reception.updateVisit(v.id, input);
      else await api.reception.addVisit(input);
      onSaved(v.id ? '予定を直しました。' : '予定を入れました。');
    } catch (e) { setNote({ kind: 'error', text: describeError(e, '保存できませんでした') }); }
  };
  return (
    <div className="card rcp-form">
      <div className="rcp-grid">
        <label>日付<input type="date" value={v.date} onChange={(e) => set({ date: e.target.value })} /></label>
        <label>時刻<input type="time" value={v.time} step={300} onChange={(e) => set({ time: e.target.value })} /></label>
        <label>人数<input type="number" min={1} max={RECEPTION_LIMITS.partyMax} value={v.partySize} onChange={(e) => set({ partySize: e.target.value })} /></label>
        <label>会社<input value={v.visitorCompany} maxLength={RECEPTION_LIMITS.companyChars} onChange={(e) => set({ visitorCompany: e.target.value })} /></label>
        <label>名前<input value={v.visitorName} maxLength={RECEPTION_LIMITS.nameChars} onChange={(e) => set({ visitorName: e.target.value })} /></label>
        <label>メールアドレス<input type="email" value={v.visitorEmail} maxLength={RECEPTION_LIMITS.emailChars} onChange={(e) => set({ visitorEmail: e.target.value })} /></label>
      </div>
      <div className="rcp-field"><span>相手</span><HostPicker people={people} value={v.hostUserIds} onChange={(ids) => set({ hostUserIds: ids })} /></div>
      <label>案内<input value={v.instruction} maxLength={RECEPTION_LIMITS.instructionChars} placeholder="会議室 A に案内" onChange={(e) => set({ instruction: e.target.value })} /></label>
      <NoteText note={note} />
      <div className="row">
        <button className="btn" disabled={v.hostUserIds.length === 0 || (!v.visitorCompany.trim() && !v.visitorName.trim())} onClick={() => void save()}>保存</button>
        <button className="btn ghost" onClick={onCancel}>キャンセル</button>
      </div>
    </div>
  );
}

/** 約束の無い来訪を知らせる欄（会いたい人が分からなければ、代わりの人に知らせる）。 */
function WalkInForm({ people, onCancel, onDone }: { people: Person[]; onCancel: () => void; onDone: (text: string, checkinId: string | null) => void }) {
  const [v, setV] = useState({ visitorCompany: '', visitorName: '', hostUserIds: [] as string[], purpose: 'noAppointment' as ReceptionPurpose, summary: '' });
  const [note, setNote] = useState<Note>(null);
  const send = async () => {
    try {
      const r = await api.reception.checkIn(v);
      onDone(v.hostUserIds.length > 0 ? '知らせました。' : '代わりの人に知らせました。', r.checkin.id);
    } catch (e) { setNote({ kind: 'error', text: describeError(e, '知らせられませんでした') }); }
  };
  return (
    <div className="card rcp-form">
      <div className="rcp-grid">
        <label>会社<input value={v.visitorCompany} maxLength={RECEPTION_LIMITS.companyChars} onChange={(e) => setV({ ...v, visitorCompany: e.target.value })} /></label>
        <label>名前<input value={v.visitorName} maxLength={RECEPTION_LIMITS.nameChars} onChange={(e) => setV({ ...v, visitorName: e.target.value })} /></label>
        <label>用件
          <select value={v.purpose} onChange={(e) => setV({ ...v, purpose: e.target.value as ReceptionPurpose })}>
            {(['noAppointment', 'delivery', 'other'] as const).map((p) => <option key={p} value={p}>{RECEPTION_PURPOSE_LABELS[p]}</option>)}
          </select>
        </label>
      </div>
      <div className="rcp-field"><span>会いたい人</span><HostPicker people={people} value={v.hostUserIds} onChange={(ids) => setV({ ...v, hostUserIds: ids })} /></div>
      <label>ひとこと<input value={v.summary} maxLength={RECEPTION_LIMITS.summaryChars} onChange={(e) => setV({ ...v, summary: e.target.value })} /></label>
      <NoteText note={note} />
      <div className="row">
        <button className="btn" disabled={!v.visitorCompany.trim() && !v.visitorName.trim()} onClick={() => void send()}>知らせる</button>
        <button className="btn ghost" onClick={onCancel}>キャンセル</button>
      </div>
    </div>
  );
}

/** 来訪の記録（新しい順。会社・名前・用件と期間で探し、そのまま CSV で書き出せる）。 */
function Records({ onOpen, changeKey, farewell }: {
  onOpen: (id: string) => void; changeKey: string;
  /** 帰った時刻を残す会社か（「いま社内にいるお客様」と、帰った時刻を出す） */
  farewell: boolean;
}) {
  const [q, setQ] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [inside, setInside] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<Note>(null);
  const [page, setPage] = useState(0);
  const [data, setData] = useState<{ checkins: ReceptionCheckinView[]; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const query = useMemo((): Record<string, string> => ({
    ...(q.trim() ? { q: q.trim() } : {}),
    ...(inside ? { inside: '1' } : {
      ...(from ? { from: new Date(`${from}T00:00:00+09:00`).toISOString() } : {}),
      ...(to ? { to: new Date(`${shift(to, 1)}T00:00:00+09:00`).toISOString() } : {}),
    }),
  }), [q, from, to, inside]);
  const exportCsv = async () => {
    setBusy(true);
    try { await api.reception.exportCheckins(query); setNote(null); } catch (e) { setNote({ kind: 'error', text: describeError(e, '書き出せませんでした') }); } finally { setBusy(false); }
  };
  useEffect(() => {
    const t = setTimeout(() => {
      api.reception.checkins({ ...query, limit: String(PAGE_SIZE), offset: String(page * PAGE_SIZE) })
        .then((r) => { setData(r); setError(null); })
        .catch((e) => setError(describeError(e, '読めませんでした')));
    }, 250);
    return () => clearTimeout(t);
  }, [query, page, changeKey]);
  return (
    <div className="rcp-records">
      <div className="row wrap rcp-bar">
        <input type="search" value={q} placeholder="会社・名前・用件で探す" aria-label="探す" onChange={(e) => { setQ(e.target.value); setPage(0); }} />
        {!inside && (
          <span className="rcp-period row">
            <input type="date" value={from} max={to || undefined} aria-label="いつから" onChange={(e) => { setFrom(e.target.value); setPage(0); }} />
            〜
            <input type="date" value={to} min={from || undefined} aria-label="いつまで" onChange={(e) => { setTo(e.target.value); setPage(0); }} />
          </span>
        )}
        {farewell && <button className={`btn small ${inside ? '' : 'ghost'}`} aria-pressed={inside} onClick={() => { setInside(!inside); setPage(0); }}>いま社内にいるお客様</button>}
        <button className="btn ghost small" disabled={busy || !data || data.total === 0} onClick={() => void exportCsv()}>CSV で書き出す</button>
      </div>
      <NoteText note={note} />
      {error && <p className="error">{error}</p>}
      {data && data.checkins.length === 0 && <p className="muted">{inside ? 'いま社内にいるお客様はいません。' : q.trim() || from || to ? '当たる記録はありません。' : 'まだ記録がありません。'}</p>}
      {data && data.checkins.length > 0 && (
        <>
          <Pager page={page} total={data.total} onPage={setPage} />
          <div className="table-scroll"><table className="table rcp-table">
            <thead><tr><th>来た日時</th>{farewell && <th>帰った時刻</th>}<th>来訪者</th><th>相手</th><th>用件</th><th>結果</th></tr></thead>
            <tbody>
              {data.checkins.map((c) => (
                <tr key={c.id}>
                  <td className="nowrap">{whenLabel(c.arrivedAt)}</td>
                  {farewell && <td className="nowrap">{c.leftAt ? timeOf(c.leftAt) : '—'}</td>}
                  <td><button className="link" onClick={() => onOpen(c.id)}>{visitorOf(c.visitorCompany, c.visitorName)}</button></td>
                  <td>{c.hostNames.join('・') || '—'}</td>
                  <td>{RECEPTION_PURPOSE_LABELS[c.purpose]}{c.summary && <div className="small muted">{c.summary}</div>}</td>
                  <td><span className={`badge rcp-outcome is-${c.outcome}`}>{RECEPTION_OUTCOME_LABELS[c.outcome]}</span></td>
                </tr>
              ))}
            </tbody>
          </table></div>
        </>
      )}
    </div>
  );
}

/** 設定（受付の担当だけ）。代わりの人・案内・受付係・はじめの言葉・帰るときの受付・記録を残す日数。 */
function Settings({ overview, onSaved }: { overview: Overview; onSaved: () => void }) {
  const s = overview.settings!;
  // 保存されている中身を、欄に入れる形にしたもの（数は文字で持つ）。直したところがあるかを比べる
  const saved = {
    fallbackUserIds: s.fallbackUserIds, guidance: s.guidance, retentionDays: String(s.retentionDays), voice: s.voice, speakingStyle: s.speakingStyle,
    dailyVoiceLimit: String(s.dailyVoiceLimit), persona: receptionistOf(s.persona).id, language: s.language, farewell: s.farewell,
  };
  const [v, setV] = useState(saved);
  const set = (p: Partial<typeof v>) => setV({ ...v, ...p });
  const { fallbackUserIds: fallback, guidance, persona, voice, speakingStyle } = v;
  /** 登録する前に確かめている絵（第56.31.2節） */
  const [picked, setPicked] = useState<File | null>(null);
  const setGuidance = (p: Partial<typeof guidance>) => set({ guidance: { ...guidance, ...p } });
  const save = async () => {
    await api.reception.saveSettings({ ...v, retentionDays: Number(v.retentionDays), dailyVoiceLimit: Number(v.dailyVoiceLimit) });
    onSaved();
  };
  return (
    <div className="card rcp-form">
      <div className="rcp-field">
        <span>代わりの人</span>
        <HostPicker people={overview.people} value={fallback} onChange={(x) => set({ fallbackUserIds: x })} />
        {fallback.length === 0 && <span className="small muted">{overview.fallback.map((p) => p.name).join('・')}（管理者）</span>}
      </div>
      <label className="is-mid">お待ちいただく場所<input value={guidance.waiting} maxLength={RECEPTION_LIMITS.guidanceChars} placeholder="1 階のロビー" onChange={(e) => setGuidance({ waiting: e.target.value })} /></label>
      <label>会議室への道順<textarea rows={2} value={guidance.directions} maxLength={RECEPTION_LIMITS.guidanceChars} onChange={(e) => setGuidance({ directions: e.target.value })} /></label>
      <label>担当が応じないとき<textarea rows={2} value={guidance.fallback} maxLength={RECEPTION_LIMITS.guidanceChars} onChange={(e) => setGuidance({ fallback: e.target.value })} /></label>
      <label className="is-mid">内線の番号<input value={guidance.extension} maxLength={RECEPTION_LIMITS.extensionChars} placeholder="100 番（受付の横の電話から）" onChange={(e) => setGuidance({ extension: e.target.value })} /></label>
      <div className="rcp-field">
        <span>受付係</span>
        <div className="rcp-personas">
          {RECEPTIONIST_PRESETS.map((p) => <PersonaChoice key={p.id} id={p.id} label={p.label} on={persona === p.id} onPick={() => set({ persona: p.id })} />)}
          {s.imageFileId && <PersonaChoice id={RECEPTIONIST_IMAGE.id} label={RECEPTIONIST_IMAGE.label} image={api.reception.imageUrl(s.imageFileId)} on={persona === RECEPTIONIST_IMAGE.id} onPick={() => set({ persona: RECEPTIONIST_IMAGE.id })} />}
          {!s.imageFileId && <AddImage onFile={setPicked} />}
        </div>
        <OwnImage fileId={s.imageFileId ?? null} picked={picked} onFile={setPicked} onChanged={(next) => { set({ persona: next.persona }); setPicked(null); onSaved(); }} />
      </div>
      <div className="rcp-field">
        <label htmlFor="rcp-voice">受付係の声</label>
        <VoiceTest run={() => api.reception.voiceTest({ voice, speakingStyle, persona })}>
          <select id="rcp-voice" value={voice} onChange={(e) => set({ voice: e.target.value })}>
            <option value="">既定（{receptionistOf(persona).voice}）</option>
            {VOICE_CHOICES.map((c) => <option key={c.name} value={c.name}>{c.name}（{c.note}）</option>)}
          </select>
        </VoiceTest>
      </div>
      <label className="is-mid">話し方<input value={speakingStyle} maxLength={RECEPTION_LIMITS.styleChars} placeholder="明るく、ゆっくり" onChange={(e) => set({ speakingStyle: e.target.value })} /></label>
      <label className="is-short">はじめの言葉
        <select value={v.language} onChange={(e) => set({ language: e.target.value as ReceptionLanguage })}>
          {(Object.keys(RECEPTION_LANGUAGE_LABELS) as ReceptionLanguage[]).map((l) => <option key={l} value={l}>{RECEPTION_LANGUAGE_LABELS[l]}</option>)}
        </select>
      </label>
      <label className="check"><input type="checkbox" checked={v.farewell} onChange={(e) => set({ farewell: e.target.checked })} />帰るときも受け付ける</label>
      <div className="rcp-numbers">
        <label>声で受ける回数（1 日）<span><input type="number" min={0} max={RECEPTION_LIMITS.dailyVoiceMax} value={v.dailyVoiceLimit} onChange={(e) => set({ dailyVoiceLimit: e.target.value })} />回</span></label>
        <label>記録を残す日数<span><input type="number" min={RECEPTION_LIMITS.retentionMinDays} max={RECEPTION_LIMITS.retentionMaxDays} value={v.retentionDays} onChange={(e) => set({ retentionDays: e.target.value })} />日</span></label>
      </div>
      <div className="row"><SaveButton value={v} saved={saved} run={save} /></div>
    </div>
  );
}

/** 受付係の人物の見本（第56.10節）。会社の絵は `image` の URL を出す。 */
function PersonaChoice({ id, label, image, on, onPick }: { id: string; label: string; image?: string; on: boolean; onPick: () => void }) {
  return (
    <button type="button" className={`rcp-persona${on ? ' on' : ''}`} aria-pressed={on} onClick={onPick}>
      <ReceptionistSample persona={id} {...(image ? { image } : {})} />
      <span>{label}</span>
    </button>
  );
}

/** 絵のファイルを選ぶボタン。 */
function ImagePick({ className, children, onFile }: { className: string; children: ReactNode; onFile: (f: File) => void }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <button type="button" className={className} onClick={() => input.current?.click()}>{children}</button>
      <input ref={input} type="file" hidden accept="image/png,image/jpeg" aria-label="受付係の絵"
        onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) onFile(f); }} />
    </>
  );
}

/**
 * 会社が用意した絵の登録・取り替え・削除（第56.31.2節）。選んだ絵は、権利と同意に印を付けてから登録する。
 * 登録すると、すぐに受付係になる（ほかの欄の直しは、保存を押すまでそのまま）。
 */
function OwnImage({ fileId, picked, onFile, onChanged }: { fileId: string | null; picked: File | null; onFile: (f: File | null) => void; onChanged: (s: ReceptionSettings) => void }) {
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  useEffect(() => {
    setAgreed(false);
    setError(null);
    if (!picked) { setPreview(null); return; }
    const url = URL.createObjectURL(picked);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [picked]);
  const run = (work: () => Promise<{ settings: ReceptionSettings }>, failed: string) => {
    setBusy(true);
    setError(null);
    work().then((r) => onChanged(r.settings)).catch((e) => setError(describeError(e, failed))).finally(() => setBusy(false));
  };
  const save = (file: File) => run(async () => {
    const r = await receptionImageOf(file);
    if ('error' in r) throw new Error(r.error);
    return api.reception.setImage(r.image);
  }, '登録できませんでした');
  const remove = () => {
    if (window.confirm('会社の絵を削除しますか。受付係に選んでいれば、「女性（3D）」に戻ります')) run(() => api.reception.removeImage(), '削除できませんでした');
  };
  return (
    <>
      {picked ? (
        <div className="rcp-image-confirm">
          {preview && <ReceptionistSample persona={RECEPTIONIST_IMAGE.id} image={preview} />}
          <div>
            <label className="check"><input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />この絵を使う権利があり、写っている人の同意を得ている</label>
            <div className="row">
              <button type="button" className="btn small" disabled={!agreed || busy} onClick={() => save(picked)}>{busy ? '登録しています…' : '受付係にする'}</button>
              <button type="button" className="btn ghost small" disabled={busy} onClick={() => onFile(null)}>キャンセル</button>
            </div>
          </div>
        </div>
      ) : fileId && (
        <div className="row">
          <ImagePick className="btn ghost small" onFile={onFile}>絵を替える</ImagePick>
          <button type="button" className="btn ghost small" disabled={busy} onClick={remove}>絵を削除</button>
        </div>
      )}
      {error && <p className="error" role="alert">{error}</p>}
    </>
  );
}

/** 絵が無いとき、人物の並びの最後に出す「会社の絵」。 */
function AddImage({ onFile }: { onFile: (f: File) => void }) {
  return <ImagePick className="rcp-persona is-add" onFile={onFile}><span className="rcp-persona-plus" aria-hidden="true">＋</span><span>{RECEPTIONIST_IMAGE.label}</span></ImagePick>;
}

/** 受付の端末（端末で開くアドレスと QR・登録・名前・削除・接続中か。第56.4節）。登録の QR から開いたときは番号を入れておく。 */
function Devices() {
  const [list, setList] = useState<ReceptionDevice[] | null>(null);
  /** 人事が社員証の打刻を許していれば、端末を出退勤にも使える（第56.27節） */
  const [badgeAllowed, setBadgeAllowed] = useState(false);
  const [code, setCode] = useState(() => new URLSearchParams(location.search).get('pair')?.replace(/\D/g, '').slice(0, 6) ?? '');
  const [name, setName] = useState('');
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null);
  const [note, setNote] = useState<Note>(null);
  const [qr, setQr] = useState<string | null>(null);
  const kioskUrl = `${location.origin}/reception/kiosk`;
  useEffect(() => () => { if (qr) URL.revokeObjectURL(qr); }, [qr]);
  const toggleQr = async () => {
    if (qr) { setQr(null); return; }
    try {
      const blob = await api.reception.kioskQr();
      if (blob) setQr(URL.createObjectURL(blob)); else setNote({ kind: 'error', text: 'QR を出せませんでした' });
    } catch (e) { setNote({ kind: 'error', text: describeError(e, 'QR を出せませんでした') }); }
  };
  const load = useCallback(() => {
    api.reception.devices().then((r) => { setList(r.devices); setBadgeAllowed(r.badgeAllowed); }).catch((e) => setNote({ kind: 'error', text: describeError(e, '読めませんでした') }));
  }, []);
  useEffect(() => {
    load();
    const t = window.setInterval(load, 30_000);
    return () => clearInterval(t);
  }, [load]);
  const add = async () => {
    try {
      const r = await api.reception.addDevice(code, name);
      setNote({ kind: 'ok', text: `「${r.device.name}」を登録しました。` });
      setCode(''); setName('');
      load();
    } catch (e) { setNote({ kind: 'error', text: describeError(e, '登録できませんでした') }); }
  };
  const rename = async () => {
    if (!editing) return;
    try {
      await api.reception.renameDevice(editing.id, editing.name);
      setEditing(null);
      load();
    } catch (e) { setNote({ kind: 'error', text: describeError(e, '名前を変えられませんでした') }); }
  };
  const changeRole = async (d: ReceptionDevice, role: ReceptionDeviceRole) => {
    try {
      await api.reception.setDeviceRole(d.id, role);
      load();
    } catch (e) { setNote({ kind: 'error', text: describeError(e, '役割を変えられませんでした') }); }
  };
  const remove = async (d: ReceptionDevice) => {
    if (!window.confirm(`受付の端末「${d.name}」を削除しますか。`)) return;
    try {
      await api.reception.removeDevice(d.id);
      load();
    } catch (e) { setNote({ kind: 'error', text: describeError(e, '削除できませんでした') }); }
  };
  return (
    <div className="card rcp-form rcp-devices">
      <h3>受付の端末</h3>
      <div className="row wrap rcp-kiosk-url">
        <span className="small muted">端末で開くアドレス</span>
        <code className="grow">{kioskUrl}</code>
        <button className="btn ghost small" onClick={() => void copyText(kioskUrl).then((ok) => setNote(ok ? { kind: 'ok', text: 'アドレスをコピーしました' } : { kind: 'error', text: 'コピーできませんでした' }))}>コピー</button>
        <button className="btn ghost small" aria-pressed={qr !== null} onClick={() => void toggleQr()}>QR</button>
        <button className="btn ghost small" onClick={() => void api.reception.notice().catch((e) => setNote({ kind: 'error', text: describeError(e, '掲示を作れませんでした') }))}>掲示の PDF</button>
      </div>
      {qr && <img className="rcp-kiosk-qr" src={qr} alt="端末で受付のページを開く QR" width={160} height={160} />}
      {list && list.length > 0 && (
        <ul className="rcp-device-list">
          {list.map((d) => (
            <li key={d.id} className="row wrap">
              {editing?.id === d.id ? (
                <>
                  <input value={editing.name} maxLength={RECEPTION_LIMITS.deviceNameChars} aria-label="端末の名前" onChange={(e) => setEditing({ ...editing, name: e.target.value })} />
                  <button className="btn" onClick={() => void rename()}>保存</button>
                  <button className="btn ghost" onClick={() => setEditing(null)}>キャンセル</button>
                </>
              ) : (
                <>
                  <span className="grow">{d.name}</span>
                  {(badgeAllowed || d.role !== 'visitor') && (
                    <select value={badgeAllowed ? d.role : 'visitor'} disabled={!badgeAllowed} aria-label="端末の役割" onChange={(e) => void changeRole(d, e.target.value as ReceptionDeviceRole)}>
                      {(Object.keys(RECEPTION_DEVICE_ROLE_LABELS) as ReceptionDeviceRole[]).map((r) => <option key={r} value={r}>{RECEPTION_DEVICE_ROLE_LABELS[r]}</option>)}
                    </select>
                  )}
                  <span className={`badge ${d.online ? 'ok' : 'warn'}`}>{d.online ? '接続中' : '未接続'}</span>
                  {d.drawingIssue && <span className="small muted">{RECEPTION_DRAWING_ISSUE_LABELS[d.drawingIssue]}</span>}
                  <button className="btn ghost" onClick={() => setEditing({ id: d.id, name: d.name })}>名前を変える</button>
                  <button className="btn danger" onClick={() => void remove(d)}>削除</button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {list && list.length < RECEPTION_LIMITS.deviceMax && (
        <div className="row wrap rcp-bar">
          <input value={code} inputMode="numeric" maxLength={6} placeholder="端末の番号（6 桁）" aria-label="端末の番号" onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} />
          <input value={name} maxLength={RECEPTION_LIMITS.deviceNameChars} placeholder="1 階の入口" aria-label="端末の名前" onChange={(e) => setName(e.target.value)} />
          <button className="btn" disabled={code.length !== 6} onClick={() => void add()}>登録</button>
        </div>
      )}
      <NoteText note={note} />
    </div>
  );
}

const RESPONSES: ReceptionResponseKind[] = ['coming', 'wait', 'room', 'proxy', 'decline'];

/** 返事の画面（知らせから開く。第56.9節）。1 回押せばよく、押し直せば置き換える。 */
export function ReceptionReply({ id }: { id: string }) {
  const [c, setC] = useState<ReceptionCheckinView | null>(null);
  const [farewell, setFarewell] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [minutes, setMinutes] = useState(5);
  const [say, setSay] = useState('');
  const [note, setNote] = useState<Note>(null);
  useEffect(() => {
    api.reception.checkin(id).then((r) => { setC(r.checkin); setFarewell(r.farewell); setSay(r.checkin.response?.note ?? ''); setError(null); })
      .catch((e) => setError(describeError(e, '読めませんでした')));
  }, [id]);
  const answer = async (kind: ReceptionResponseKind) => {
    try {
      const r = await api.reception.respond(id, { kind, ...(kind === 'wait' ? { minutes } : {}), note: say });
      setC(r.checkin);
      setNote({ kind: 'ok', text: `「${RECEPTION_RESPONSE_LABELS[kind]}」と返しました。` });
    } catch (e) { setNote({ kind: 'error', text: describeError(e, '返せませんでした') }); }
  };
  const left = async (on: boolean) => {
    try { setC((await api.reception.setLeft(id, on)).checkin); setNote(null); } catch (e) { setNote({ kind: 'error', text: describeError(e, '残せませんでした') }); }
  };
  const waited = useMemo(() => (c ? Math.max(0, Math.round((Date.now() - Date.parse(c.arrivedAt)) / 60_000)) : 0), [c]);
  if (error) return <p className="error">{error}</p>;
  if (!c) return <p className="muted">読み込み中…</p>;
  return (
    <div className="rcp-reply">
      <div className="card">
        <div className="rcp-reply-who">{visitorOf(c.visitorCompany, c.visitorName)}{c.partySize > 1 && <span className="muted">（{c.partySize} 人）</span>}</div>
        <div className="muted">
          {whenLabel(c.arrivedAt)}{c.leftAt ? ` 〜 ${timeOf(c.leftAt)} お帰り` : waited < 24 * 60 ? `（${waited} 分前）` : ''}・{c.visitStartAt ? `${timeOf(c.visitStartAt)} のお約束` : RECEPTION_PURPOSE_LABELS[c.purpose]}
        </div>
        {c.summary && <p>{c.summary}</p>}
        {c.instruction && <p className="small">案内: {c.instruction}</p>}
        <p className="small muted">相手: {c.hostNames.join('・') || '—'}</p>
        <p><span className={`badge rcp-outcome is-${c.outcome}`}>{RECEPTION_OUTCOME_LABELS[c.outcome]}</span>
          {c.response && c.responderName && <span className="small muted"> {c.responderName}: {RECEPTION_RESPONSE_LABELS[c.response.kind]}{c.response.minutes ? `（${c.response.minutes} 分）` : ''}{c.response.note ? `「${c.response.note}」` : ''}</span>}
        </p>
      </div>
      <label>ひとこと<input value={say} maxLength={RECEPTION_LIMITS.summaryChars} onChange={(e) => setSay(e.target.value)} /></label>
      <div className="rcp-answers">
        {RESPONSES.map((k) => (
          <div key={k} className="rcp-answer">
            <button className={k === 'coming' ? 'btn' : 'btn ghost'} aria-pressed={c.response?.kind === k} onClick={() => void answer(k)}>{RECEPTION_RESPONSE_LABELS[k]}</button>
            {k === 'wait' && (
              <select value={minutes} aria-label="待ってもらう分" onChange={(e) => setMinutes(Number(e.target.value))}>
                {[3, 5, 10, 15, 30].map((m) => <option key={m} value={m}>{m} 分</option>)}
              </select>
            )}
          </div>
        ))}
      </div>
      {farewell && dayOf(c.arrivedAt) === dayOf(new Date()) && (
        <div className="row"><button className="btn ghost" onClick={() => void left(!c.leftAt)}>{c.leftAt ? 'お帰りを取り消す' : 'お帰りになった'}</button></div>
      )}
      <NoteText note={note} />
      {c.transcript && c.transcript.length > 0 && (
        <details className="rcp-transcript">
          <summary>受付の会話</summary>
          {c.transcript.map((l, k) => <p key={k} className={`is-${l.who}`}><span className="muted">{l.who === 'visitor' ? '来訪者' : '受付係'}</span> {l.text}</p>)}
        </details>
      )}
    </div>
  );
}

/** 来訪者が QR のアドレスをスマホで開いたページ（ログインなし。第56.6節）。受付の端末のカメラにかざす QR を大きく出す。 */
export function ReceptionInvite({ token }: { token: string }) {
  const [page, setPage] = useState<{ startAt: string; visitorLabel: string; companyName: string } | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    api.reception.invitePage(token).then(setPage).catch(() => setError(true));
  }, [token]);
  if (error) return <main className="rcp-invite"><p>この QR は使えません。</p></main>;
  if (!page) return <main className="rcp-invite"><p className="muted">読み込み中…</p></main>;
  return (
    <main className="rcp-invite">
      {page.companyName && <h1>{page.companyName}</h1>}
      <p>{page.visitorLabel}</p>
      <p className="rcp-invite-when">{whenLabel(page.startAt)}</p>
      <img src={`/v1/reception-invite/${encodeURIComponent(token)}/qr.svg`} alt="受付の QR" width={260} height={260} />
      <p className="muted">受付の端末のカメラにかざしてください</p>
    </main>
  );
}
