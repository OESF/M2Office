/**
 * @file 画面の部品。入力フォームの自動生成・実行の詳細・承認トレイ・根拠の表示。
 *
 * @see 仕様書 第6章 ユーザー体験
 */

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { JOB_ORIGIN_LABELS, REJECT_REASON_MAX, hideInternalIds, roleLabel, type Artifact, type CrmSurveyRecipient, type RunStep } from '@m2office/shared';
import {
  api, describeError, type AgentSummary, type ApprovalView, type DecidedApprovalView, type JsonSchemaField, type RunDetail,
} from './api.js';
import { decisionText, rejectReasonField } from './approval-text.js';
import { Markdown, openHelp } from './help.js';
import { GoogleQuestionCard } from './GoogleAgent.js';
import { debugMode } from './debug.js';
import { Icon } from './nav.js';
import { Pager, usePaged } from './Pager.js';
import { keyLabel, useHotkey } from './keys.js';
import { RecorderDialog } from './Recorder.js';
import { DocTemplateField, SlideDesignField } from './slide-design-picker.js';
import { SlideDeckActions } from './slide-decks.js';
import { ExportButton } from './ExportButton.js';

/**
 * 通常の停止の間と、停止の予告の間に、画面の上部に出す案内（仕様書 第23.8.6節）。どちらでもなければ何も出さない。
 *
 * @remarks 閲覧のみできることと、解除の方法をヘルプの記事で示す。停止の理由は運営が管理者へ別に知らせる
 */
export function SuspendedBanner({ status, suspendAt }: { status: string; suspendAt?: string | null }) {
  if (status !== 'suspended' && suspendAt) {
    const day = new Date(suspendAt).toLocaleDateString('ja-JP', { month: 'long', day: 'numeric' });
    return (
      <div className="suspended-banner" role="status">
        <strong>{day}にご利用を停止する予定です。停止のあとは閲覧のみできます。</strong>
        {' '}<button className="link-btn" onClick={() => openHelp('faq-suspended')}>解除の方法</button>
      </div>
    );
  }
  if (status !== 'suspended') return null;
  return (
    <div className="suspended-banner" role="status">
      <strong>ご利用を停止しています。閲覧のみできます。</strong>
      {' '}<button className="link-btn" onClick={() => openHelp('faq-suspended')}>解除の方法</button>
    </div>
  );
}

/**
 * 「〇〇との接続が要ります」と接続のボタン（仕様書 第12.11.6.3節「求められたときに接続する」）。
 *
 * @remarks 押すと相手のサービスの許可の画面へ移り、終わると個人設定に戻る
 */
export function ConnectPrompt({ id, name }: { id: string; name: string }) {
  const [error, setError] = useState<string | null>(null);
  const connect = async () => {
    try {
      location.href = (await api.connectConnection(id)).url;
    } catch (err) {
      setError(describeError(err, '接続を始められませんでした'));
    }
  };
  return (
    <div className="connect-prompt">
      <span>「{name}」との接続が要ります</span>
      <button type="button" className="btn small" onClick={() => void connect()}>{name}と接続する</button>
      {error && <span className="error small">{error}</span>}
    </div>
  );
}

/**
 * 入力スキーマからフォームを自動生成する（仕様書 FR-202）。
 *
 * エージェントが増えても画面側の実装を変えないため、
 * 定義の `inputs` からフォームを組み立てる。
 */
export function AgentForm({
  agent, onSubmitted, initial, fill,
}: {
  agent: AgentSummary;
  onSubmitted: (runId: string) => void;
  /** 初めから入れておく値。秘書に渡したファイルを引き継ぐのに使う（仕様書 第10.10.3節）。 */
  initial?: Record<string, string>;
  /**
   * あとから入れ直す値。題名の「？」の中の実行例から渡る（仕様書 第6.10.5.1節）。
   * 押すたびに新しい入れ物で渡るため、同じ例を二度押しても入り直す。
   */
  fill?: Record<string, string> | null;
}) {
  const [values, setValues] = useState<Record<string, string>>(initial ?? {});
  // 押すキーから実行するときも、必須のファイルの欄が空なら実行しない
  const fileMissingRef = useRef(false);
  useEffect(() => { if (fill) setValues(fill); }, [fill]);
  // 入力欄から手を離さずに実行できるようにする（仕様書 第6.11.1節 k2）
  const hotkey = keyLabel('Mod+Enter');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 入力欄の中からでも効く（Mod を伴うため。仕様書 第6.11.2節）
  useHotkey('Mod+Enter', () => { if (!busy && !fileMissingRef.current) void submit(); });

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      const { runId } = await api.createJob(agent.id, values);
      onSubmitted(runId);
    } catch (err) {
      setError(describeError(err, '実行を開始できませんでした'));
    } finally {
      setBusy(false);
    }
  }

  // 本人がまだ接続していない会社の接続（仕様書 第12.11.6.3節）。接続するまで実行できない
  const missing = agent.needsConnection ?? [];
  // 必須のファイルの欄が空なら実行できない（第6.10.4.1節）
  const required = new Set(agent.inputs?.required ?? []);
  const fileMissing = Object.entries(agent.inputs?.properties ?? {})
    .some(([k, f]) => f.format === 'file' && required.has(k) && !values[k]);
  fileMissingRef.current = fileMissing;

  return (
    <>
    <div className="card">
      {missing.map((m) => <ConnectPrompt key={m.id} id={m.id} name={m.name} />)}
      <InputFields agent={agent} values={values} onChange={(key, v) => setValues((s) => ({ ...s, [key]: v }))} />
      {error && <p className="error">{error}</p>}
      <button className="btn" onClick={submit} disabled={busy || missing.length > 0 || fileMissing} title={hotkey ? `実行する（${hotkey}）` : '実行する'}>
        {busy ? '開始しています…' : '実行'}
        {hotkey && <kbd className="btn-key">{hotkey}</kbd>}
      </button>
    </div>
    </>
  );
}

/**
 * 時間のかかる処理（AI の作成など）の間に出す、回る印と言葉。動いていることを示す（仕様書 第6.2.2.2節）。
 *
 * @remarks 回る印は秘書の欄・実行の詳細と同じ `.spin`。動きを抑える設定の端末では回さない
 */
export function Busy({ children }: { children: ReactNode }) {
  return <span className="busy-label"><span className="spin" aria-hidden="true" />{children}</span>;
}

/** 質問の欄で続けて聞ける業務（社内ナレッジ Q&A。仕様書 第9.5.4節）。 */
export const KNOWLEDGE_QA_AGENT_ID = 'knowledge-qa';

/**
 * 質問の欄と、その右の「実行」（社内ナレッジ Q&A。仕様書 第9.5.4節）。
 *
 * Enter で実行し、Shift+Enter で改行する。答えの画面の上にも置き、メニューへ戻らずに続けて聞けるようにする。
 *
 * @param initial 初めに入れておく質問（答えの画面では前の質問）
 * @param fill あとから入れ直す値（題名の「？」の実行例から）。押すたびに新しい入れ物で渡るため、同じ例を二度押しても入り直す
 */
export function AskBox({ agentId, initial = '', fill, placeholder, onSubmitted }: {
  agentId: string;
  initial?: string;
  fill?: Record<string, string> | null;
  placeholder?: string;
  /** 始めた実行と、聞いた質問の文。 */
  onSubmitted: (runId: string, question?: string) => void;
}) {
  const [question, setQuestion] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { setQuestion(initial); }, [initial]);
  useEffect(() => { if (fill) setQuestion(fill['question'] ?? ''); }, [fill]);

  async function submit() {
    if (!question.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const { runId } = await api.createJob(agentId, { question: question.trim() });
      onSubmitted(runId, question.trim());
    } catch (err) {
      setError(describeError(err, '実行を開始できませんでした'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card">
      <div className="ask-box">
        <textarea
          aria-label="知りたいこと" rows={2} value={question} placeholder={placeholder}
          onChange={(e) => setQuestion(e.target.value)}
          onKeyDown={(e) => {
            // Enter で実行し、Shift+Enter で改行する。変換を確定する Enter では実行しない
            if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
            e.preventDefault();
            void submit();
          }}
        />
        <button className="btn" onClick={() => void submit()} disabled={busy || !question.trim()} title="実行する（Enter）">
          {busy ? '開始しています…' : '実行'}
        </button>
      </div>
      {error && <p className="error">{error}</p>}
    </div>
  );
}

/**
 * 業務の入力の欄を、定義（`inputs`）から並べる。
 *
 * @remarks 実行の画面と定時実行の登録（仕様書 第6.1.7節）で同じ欄を出すために共通にしている。
 */
export function InputFields({ agent, values, onChange }: {
  agent: AgentSummary;
  values: Record<string, string>;
  onChange: (key: string, value: string) => void;
}) {
  const props = agent.inputs?.properties ?? {};
  const required = new Set(agent.inputs?.required ?? []);
  // 続いて並ぶスライドのスイッチ（2 択）は、横に並べる
  const groups: [string, JsonSchemaField][][] = [];
  for (const entry of Object.entries(props)) {
    const last = groups.at(-1);
    if (entry[1].format === 'switch' && last?.[0]?.[1].format === 'switch') last.push(entry);
    else groups.push([entry]);
  }
  const field = ([key, f]: [string, JsonSchemaField]) => (
    <Field key={key} name={key} field={f} required={required.has(key)} value={values[key] ?? ''} onChange={(v) => onChange(key, v)} />
  );
  return (
    <>
      {groups.map((g) => (g[0]![1].format === 'switch'
        ? <div key={g[0]![0]} className="field-switches">{g.map(field)}</div>
        : field(g[0]!)))}
    </>
  );
}

/**
 * 2 択の欄（形 `switch`。`enum` は [切った値, 入れた値]）。スライドのスイッチにし、右に今の値を出す。
 */
function SwitchField({ name, field, value, onChange }: { name: string; field: JsonSchemaField; value: string; onChange: (v: string) => void }) {
  const [off, on] = [field.enum?.[0] ?? '', field.enum?.[1] ?? ''];
  const current = value || field.default || off;
  const checked = current === on;
  return (
    <div className="field switch-field">
      <label className="switch-label" htmlFor={name}>
        <span>{field.title ?? name}</span>
        <button
          id={name} type="button" role="switch" aria-checked={checked} className={checked ? 'switch on' : 'switch'}
          onClick={() => onChange(checked ? off : on)}
        ><span /></button>
        <span className="muted small">{current}</span>
      </label>
    </div>
  );
}

function Field({
  name, field, required, value, onChange,
}: {
  name: string;
  field: JsonSchemaField;
  required: boolean;
  value: string;
  onChange: (v: string) => void;
}) {
  const label = `${field.title ?? name}${required ? '（必須）' : ''}`;
  // 説明の文を足すより、例を薄く置く（仕様書 第6.10.4.1節）。例が無ければ何も出さない
  const hint = field.examples?.[0] ? `例: ${field.examples[0]}` : undefined;
  // 画面の操作や秘書が渡す値（作り直すスライドの ID・これまでの会話など。仕様書 第9.2.8節）。欄は出さない
  if (field.format === 'hidden') return null;
  // 2 択はスライドのスイッチ（第9.4.2節「作ったスライドの扱い」）
  if (field.format === 'switch' && field.enum?.length === 2) return <SwitchField name={name} field={field} value={value} onChange={onChange} />;
  if (field.format === 'date') return <DateField name={name} label={label} optional={!required} value={value} onChange={onChange} />;
  if (field.format === 'file') return <FileField name={name} label={label} value={value} onChange={onChange} />;
  // スライドのデザイン（第9.4.2節「組み込みのデザイン」）。見本の絵のカードから選ぶ
  if (field.format === 'slide-design') return <SlideDesignField label={field.title ?? name} value={value} onChange={onChange} />;
  // 文書のテンプレート（第9.5.5.2節「文書のテンプレート」）。見本の並びから選ぶ
  if (field.format === 'doc-template') return <DocTemplateField label={field.title ?? name} value={value} onChange={onChange} />;
  // 表のテンプレート（第9.5.5.2節「表の作成の扱いとテンプレート」）
  if (field.format === 'sheet-template') return <DocTemplateField label={field.title ?? name} value={value} onChange={onChange} kind="sheet" />;
  if (field.enum?.length) {
    return (
      <div className="field">
        <label htmlFor={name}>{label}</label>
        <select id={name} value={value || (required ? field.enum[0] : '')} onChange={(e) => onChange(e.target.value)}>
          {!required && <option value="">{field.enum[0]}</option>}
          {field.enum.slice(required ? 0 : 1).map((v) => <option key={v} value={v}>{v}</option>)}
        </select>
      </div>
    );
  }
  return (
    <div className="field">
      <label htmlFor={name}>{label}</label>
      {field.format === 'textarea' ? (
        <textarea id={name} value={value} placeholder={hint} onChange={(e) => onChange(e.target.value)} />
      ) : (
        <input id={name} value={value} placeholder={hint} onChange={(e) => onChange(e.target.value)} />
      )}
    </div>
  );
}

/** 業務と秘書に渡せるファイル（第9.4.1節。録音は第9.4.5節）。 */
export const FILE_ACCEPT = '.pdf,.xlsx,.csv,.docx,.png,.jpg,.jpeg,.mp3,.m4a,.wav,audio/mpeg,audio/mp4,audio/x-m4a,audio/wav';
const FILE_MAX_BYTES = 10 * 1024 * 1024;
const AUDIO_MAX_BYTES = 200 * 1024 * 1024;

/** 録音のファイルか（名前で見る。中身はサーバーが確かめる）。 */
export const isRecordingFile = (f: File) => /\.(mp3|m4a|wav)$/i.test(f.name);

/** 上げる前に断る大きさ（録音は 200 MB、ほかは 10 MB）。超えていなければ `null`。 */
export function tooLargeMessage(f: File): string | null {
  if (isRecordingFile(f)) return f.size > AUDIO_MAX_BYTES ? '200 MB を超える録音は渡せません' : null;
  return f.size > FILE_MAX_BYTES ? '10 MB を超えるファイルは渡せません' : null;
}

/**
 * ファイルの入力（仕様書 第6.10.4.1節）。選ぶかドラッグすると、すぐに上げて、業務にはファイルの ID を渡す。
 *
 * @remarks 形式と大きさはサーバーが確かめる。大きすぎるものは上げる前に断る。秘書から渡したファイルは ID から名前を引いて出す。
 * 録音を受け取る欄（名前に「録音」を含む）には、その場で録る「録音する」も置く（第9.4.5.1節）
 */
function FileField({ name, label, value, onChange }: {
  name: string; label: string; value: string; onChange: (v: string) => void;
}) {
  const [fileName, setFileName] = useState<string | null>(null);
  const [recording, setRecording] = useState(false);
  const takesRecording = label.includes('録音');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  // はじめから入っているファイル（秘書から開いたとき）の名前を引く
  useEffect(() => {
    if (!value || fileName) return;
    api.fileMeta(value).then((m) => setFileName(m.name)).catch(() => setFileName('渡したファイル'));
  }, [value, fileName]);

  const take = async (f: File | undefined) => {
    if (!f) return;
    setError(null);
    const large = tooLargeMessage(f);
    if (large) { setError(large); return; }
    setBusy(true);
    setSent(null);
    try {
      const up = await api.uploadFile(f, isRecordingFile(f) ? setSent : undefined);
      setFileName(up.name);
      onChange(up.id);
    } catch (e) {
      setError(describeError(e, 'ファイルを渡せませんでした'));
    } finally {
      setBusy(false);
      setSent(null);
    }
  };

  return (
    <div className="field">
      <label htmlFor={name}>{label}</label>
      <div
        className={`file-drop${over ? ' over' : ''}`}
        onDragOver={(e) => { e.preventDefault(); setOver(true); }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); void take(e.dataTransfer.files[0]); }}
      >
        {value && fileName ? (
          <>
            <span className="file-name">{fileName}</span>
            <button type="button" className="btn ghost small" onClick={() => { onChange(''); setFileName(null); }}>外す</button>
          </>
        ) : (
          <>
            <button type="button" id={name} className="btn ghost small" disabled={busy} onClick={() => input.current?.click()}>
              {busy ? (sent !== null ? `渡しています… ${Math.round(sent * 100)}%` : '渡しています…') : 'ファイルを選ぶ'}
            </button>
            {takesRecording && !busy && (
              <button type="button" className="btn ghost small" onClick={() => setRecording(true)}>
                <Icon name="record" /> 録音する
              </button>
            )}
          </>
        )}
        {recording && (
          <RecorderDialog
            onDone={(f) => { setRecording(false); setError(null); setFileName(f.name); onChange(f.id); }}
            onClose={() => setRecording(false)} />
        )}
        <input ref={input} type="file" accept={FILE_ACCEPT} hidden
          onChange={(e) => { void take(e.target.files?.[0]); e.target.value = ''; }} />
      </div>
      {error && <p className="error small">{error}</p>}
    </div>
  );
}

/**
 * 日付の入力（仕様書 第6.10.4.1節）。任意の項目は、チェックボックスを入れたときだけ日付を選ぶ。
 *
 * @remarks
 * 既定ではチェックせず、日付を渡さない。チェックするとカレンダーを開く（ブラウザの日付の選び方を使う）。
 * チェックを外すと日付を消す。必須の項目はチェックボックスを付けない。
 */
function DateField({ name, label, optional, value, onChange }: {
  name: string; label: string; optional: boolean; value: string; onChange: (v: string) => void;
}) {
  const [on, setOn] = useState(!optional || value !== '');
  const input = useRef<HTMLInputElement>(null);
  const opened = useRef(false);
  useEffect(() => {
    // チェックを入れた直後に、カレンダーを開く。開けないブラウザでは、日付の欄を押せば開く
    if (!optional || !on || opened.current) return;
    opened.current = true;
    try { input.current?.showPicker?.(); } catch { /* 開けなくても、欄は使える */ }
    input.current?.focus();
  }, [on, optional]);
  const picker = (
    <input ref={input} id={name} type="date" value={value} aria-label={label} onChange={(e) => onChange(e.target.value)} />
  );
  if (!optional) {
    return <div className="field"><label htmlFor={name}>{label}</label>{picker}</div>;
  }
  return (
    <div className="field field-date">
      <label className="check">
        <input type="checkbox" checked={on} onChange={(e) => {
          setOn(e.target.checked);
          opened.current = false;
          if (!e.target.checked) onChange('');
        }} />
        {label}
      </label>
      {on && picker}
    </div>
  );
}

/**
 * 実行の答え（仕様書 第6.2.2節）。
 *
 * @remarks
 * **最後に文を返した段**の応答を使う。途中の段の文にはツールの呼び出しが混じるため、
 * その囲みは落とす。落とした結果が空なら、答えは無いものとして扱う。
 */
export function answerOf(steps: RunStep[]): string {
  for (let i = steps.length - 1; i >= 0; i--) {
    const raw = (steps[i]?.output as { text?: string } | null)?.text ?? '';
    // 推論の文に混じった内部の ID（成果物・ファイル・実行）は出さない。リンクは残す（仕様書 第6.2.2節）
    const text = hideInternalIds(raw.replace(/```tool[\s\S]*?```/g, '')).trim();
    if (text) return text;
  }
  return '';
}

/** 残す期間を過ぎるなどして中身を消した実行なら、そのことを言う（仕様書 第9.5.4節・第14.3.2節）。消していなければ `null`。 */
export function erasedNote(steps: RunStep[]): string | null {
  const erased = steps.some((s) => {
    const o = s.output as { removed?: unknown; redacted?: unknown } | null;
    return !!o && (typeof o.removed === 'string' || o.redacted === true);
  });
  return erased ? 'この実行の中身は、残す期間を過ぎたなどの理由で削除されています。' : null;
}

/** 比べるために、書式の記号と空白を落とす。 */
const plain = (t: string) => t.replace(/[#*`>\-_|]/g, '').replace(/\s+/g, '');

/**
 * 2 つの文が同じことを言っているか。片方がもう片方をそのまま含むときも同じとみなす（答えが成果物の本文を写しただけ、など）。
 *
 * @remarks 短い要約（「議事録を作りました」）は成果物に含まれないので、別のものとして両方出す
 */
export function sameText(a: string, b: string): boolean {
  const x = plain(a);
  const y = plain(b);
  if (!x || !y) return false;
  return x === y || (x.length >= 20 && y.includes(x)) || (y.length >= 20 && x.includes(y));
}

/** 途中で止められる状態（仕様書 第9.3.1節）。終わった実行は止められない。 */
const CANCELLABLE = ['queued', 'running', 'awaiting_approval'];

/**
 * 経過した時間（「（28 秒）」「（1 分 20 秒）」）。1 秒ごとに数え直す（仕様書 第6.2.2.2節・第10.11.6節）。
 *
 * @param since その動きを始めた時刻
 * @remarks 残りの時間の見込みは出さない（第10.11.5節）
 */
export function Elapsed({ since }: { since: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const start = new Date(since).getTime();
  if (!Number.isFinite(start)) return null;
  const sec = Math.max(0, Math.floor((now - start) / 1000));
  return <span className="elapsed">（{sec < 60 ? `${sec} 秒` : `${Math.floor(sec / 60)} 分 ${sec % 60} 秒`}）</span>;
}

/**
 * 段の進み具合（済んだ段 ✓・いまの段 ●・これからの段 ○）。段が 2 つ以上の業務だけに出す（仕様書 第6.2.2.2節）。
 *
 * @remarks 動いている間だけ呼ばれる（終わったら消す）
 */
function StepProgress({ plan, steps }: { plan: { stepId: string; label: string }[]; steps: RunStep[] }) {
  if (plan.length < 2) return null;
  const stateOf = (stepId: string) => {
    const rows = steps.filter((s) => s.stepId === stepId);
    if (rows.some((s) => s.status === 'running' || s.status === 'awaiting')) return 'now';
    if (rows.some((s) => s.status === 'succeeded')) return 'done';
    return 'next';
  };
  return (
    <ol className="step-progress" aria-label="進み具合">
      {plan.map((p) => {
        const st = stateOf(p.stepId);
        return (
          <li key={p.stepId} className={st} aria-current={st === 'now' ? 'step' : undefined}>
            <span aria-hidden="true">{st === 'done' ? '✓' : st === 'now' ? '●' : '○'}</span> {p.label}
          </li>
        );
      })}
    </ol>
  );
}

/**
 * 実行の詳細（仕様書 第6.2.2節・第6.2.2.2節）。
 *
 * @remarks
 * **本人が読むものと、本人が決めることだけを出す。**
 * 動いている間は「動いていること」と「いま何をしているか」だけ。終わったら途中の表示を消し、
 * 結果と成果物だけを残す。実行 ID・トークン数・費用・段の一覧・ツールの一覧は、
 * 利用者には使い道が無いため出さない（段・ツール・ID は、デバッグモードのときだけ出す）。
 *
 * @param viewerId 見ている人。依頼した本人にだけ「中止」を出す（第9.3.1節）
 * @param onCancelled 中止したあとに呼ぶ。呼び出し側が読み直す
 */
export function RunView({
  detail, viewerId, onCancelled, onOpenRun,
}: {
  detail: RunDetail;
  viewerId: string;
  onCancelled: () => void;
  /** 別の実行を開く（作ったスライドの作り直し。第9.4.2節「作ったスライドの扱い」）。無ければ作り直しの欄を出さない。 */
  onOpenRun?: (runId: string) => void;
}) {
  const { run, steps, artifacts } = detail;
  const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [leftover, setLeftover] = useState<string[] | null>(null);
  const canCancel = detail.job?.requestedBy === viewerId && CANCELLABLE.includes(run.status);
  const done = run.status === 'completed' || run.status === 'failed' || run.status === 'cancelled';
  const answer = answerOf(steps);
  // 答えの文が、成果物のどれかと同じことを言っているだけか（同じものを 2 度並べない。仕様書 第6.2.2節）
  const repeated = !!answer && artifacts.some((a: Artifact) => sameText(answer, a.body));
  /*
    いま何をしているか。段は始まった時点で作られるため、動いている段があればそれを使う。
    待ち行列に入ったばかりで段がまだ無いこともある。**推測で名前を作らない。**
  */
  const doing = steps.find((x) => x.status === 'running');
  // ツールを呼んでいる間はツールの言葉と、その動きを始めた時刻（第6.2.2.2節）。無ければ段の表示名と段を始めた時刻
  const doingInput = (doing?.input ?? {}) as { activity?: unknown; activityAt?: unknown };
  const activity = typeof doingInput.activity === 'string' && doingInput.activity ? doingInput.activity : null;
  const since = activity && typeof doingInput.activityAt === 'string' ? doingInput.activityAt : doing?.startedAt ?? null;

  async function cancel() {
    // 中止は、すでに起きたことを取り消さない。押す前に伝える（第9.3.1節）
    const ok = window.confirm(
      'この業務を止めます。\n\n'
      + 'すでに送ったメールや、作った文書、書き込んだ予定は戻りません。'
      + '呼び出している最中の処理も、途中では止まりません。\n\n'
      + '止めてよろしいですか。',
    );
    if (!ok) return;
    setCancelling(true);
    setError(null);
    try {
      const res = await api.cancelRun(run.id);
      setLeftover(res.leftoverLinks);
      onCancelled();
    } catch (err) {
      setError(describeError(err, '止められませんでした'));
    } finally {
      setCancelling(false);
    }
  }

  return (
    <>
      {/* 動いている間。だんまりにせず、動いていることだけを示す（仕様書 第6.2.2.2節） */}
      {!done && (
        <div className="card running">
          <p className="doing">
            {/* 承認待ちは人の番であり、こちらは動いていない。回さない */}
            {run.status !== 'awaiting_approval' && detail.worker !== 'down' && <span className="spin" aria-hidden="true" />}
            {run.status === 'awaiting_approval'
              ? '承認をお待ちしています'
              : detail.worker === 'down'
                // 業務を動かす裏の仕組みが止まっている。「準備しています」のまま待たせない（第8.6.7.1節「ワーカーが止まったら」）
                ? '業務を動かす仕組み（ワーカー）が止まっているため、始められません。管理者に伝えてください（動き出せば、この依頼から進みます）'
                : `${activity ?? detail.plan?.find((p) => p.stepId === doing?.stepId)?.activityLabel ?? doing?.label ?? '準備しています'}…`}
            {/* 経過した時間（第6.2.2.2節）。承認待ちは人の番なので数えない */}
            {run.status !== 'awaiting_approval' && since && <Elapsed since={String(since)} />}
          </p>
          <StepProgress plan={detail.plan ?? []} steps={steps} />
          {canCancel && (
            <button className="btn ghost small" onClick={() => void cancel()} disabled={cancelling}>
              {cancelling ? '止めています…' : '中止'}
            </button>
          )}
        </div>
      )}
      {/*
        終わった実行の答えを必ず出す（仕様書 第6.2.2節）。成果物を作らない業務もある。
        **同じことを 2 度出さない。** 答えの文が成果物と同じなら、成果物だけを出す。「結果」「成果物」の見出しは付けない
      */}
      {done && (run.failureReason || (answer && !repeated) || artifacts.length === 0) && (
        <div className="card">
          {run.failureReason && <p className="error">{run.failureReason}</p>}
          {answer && !repeated
            ? <div className="reply"><Markdown text={answer} lineBreaks answer /></div>
            : !run.failureReason && artifacts.length === 0 && <p className="muted">{erasedNote(steps) ?? '結果がありません。'}</p>}
        </div>
      )}
      {/* 誰がいつ判断したか（仕様書 第6.2.5節）。閉じた実行の記録の中ではなく、結果の近くに出す */}
      <Decisions detail={detail} />
      {error && <p className="error">{error}</p>}
      {leftover && leftover.length > 0 && (
        <p className="muted">
          作りかけの文書がドライブに残っています:{' '}
          {leftover.map((url) => (
            <a key={url} href={url} target="_blank" rel="noreferrer">{url}</a>
          ))}
        </p>
      )}
      {artifacts.map((a: Artifact) => (
        <div className="card" key={a.id}>
          {/* 題名は、成果物が 2 つ以上あって見分けが要るときだけ出す。書き出し（第52章）は題名の横に小さく置く */}
          <div className="row wrap artifact-head">
            {artifacts.length > 1 && <h3>{a.title}</h3>}
            <span className="grow" />
            {!a.slideDeckId && !a.fileId && a.body.trim() && <ExportButton kind="artifact" id={`${a.runId}:${a.id}`} />}
          </div>
          {/* 作ったスライドは URL を並べずにボタンにし、共有と作り直しを置く（第9.4.2節「作ったスライドの扱い」） */}
          {a.slideDeckId && <SlideDeckActions deckId={a.slideDeckId} {...(onOpenRun && detail.job?.requestedBy === viewerId ? { onOpenRun } : {})} />}
          {/* 書式として読み、改行を保つ。生の文字で出すと「## 決定事項」「**…**」がそのまま見える（2026-09-25 に確認） */}
          <div className="reply"><Markdown text={a.body} lineBreaks answer /></div>
          {a.fileId && (
            <button className="btn ghost small"
              onClick={() => void api.download(a.fileId!)}>
              ダウンロード
            </button>
          )}
        </div>
      ))}
      {/* 別の AI の点検を通した業務だけ。何を指摘し、どう直したかは、答えを信じてよいかの材料になる（第55.13.5節） */}
      {done && steps.some((x) => x.kind === 'review' || x.kind === 'revise') && (
        <details className="record">
          <summary>点検の記録</summary>
          <ReviewRecord steps={steps} />
        </details>
      )}
      {/* 段・ツール・ID は、利用者には使い道が無い。デバッグモードのときだけ出す（仕様書 第6.2.2.2節） */}
      {done && debugMode() && (
        <details className="record">
          <summary>実行の記録（デバッグ）</summary>
          <ul className="steps">
            {steps.map((x) => (
              <li key={x.id}>
                <span className="seq">{x.seq + 1}</span>
                <span className="name">
                  {x.label}
                  {/* 社外にもお金にも関わらない承認の段は、人を待たずに通る（仕様書 第9.3.3節、ADR-0028） */}
                  <span className="muted">（{x.kind !== 'approval' ? '処理'
                    : (x.output as { automatic?: boolean } | null)?.automatic ? '承認・自動で通過' : '承認'}）</span>
                </span>
                <span className={`status ${x.status}`}>{statusLabel(x.status)}</span>
              </li>
            ))}
          </ul>
          <h4>使ったツール</h4>
          <Evidence steps={steps} />
          <p className="muted small">実行 ID: {run.id}</p>
        </details>
      )}
    </>
  );
}

/**
 * 実行の承認の段ごとに、誰がいつ判断したか（仕様書 第6.2.5節）。自動で通過したものは「自動で通過」。
 */
function Decisions({ detail }: { detail: RunDetail }) {
  // 却下した段は `rejected` で終わる
  const gates = detail.steps.filter((x) => x.kind === 'approval' && ['succeeded', 'rejected', 'failed'].includes(x.status));
  if (gates.length === 0) return null;
  return (
    <div className="decisions small">
      {gates.map((g) => (
        // 承認の段が 1 つなら段の名前は要らない（定義を外した業務では段の ID になり、読めない）
        <p key={g.id} className="muted">
          {gates.length > 1 && g.label !== g.stepId ? `${g.label}: ` : '承認: '}
          {decisionText(detail.decisions?.find((x) => x.runStepId === g.id), g.output, when)}
        </p>
      ))}
    </div>
  );
}

/** 承認トレイ。差分を見て承認・却下する（仕様書 FR-306）。 */
export function ApprovalTray({
  items, onDecided,
}: {
  items: ApprovalView[];
  onDecided: () => void;
}) {
  return (
    <>
      {items.length === 0
        ? <div className="card"><p className="muted">承認待ちはありません</p></div>
        : items.map((a) => (a.googleQuestion
          ? <GoogleQuestionCard key={a.id} approval={a} onDone={onDecided} />
          : <ApprovalRow key={a.id} approval={a} onDecided={onDecided} />))}
      {/* 判断したもの（仕様書 第6.2.5節）。判断を待つものの下に並べる。判断するたびに読み直す */}
      <DecidedApprovals reloadKey={items.map((a) => a.id).join(',')} />
    </>
  );
}

/**
 * 判断したもの（承認の履歴。仕様書 第6.2.5節）。自分が判断した承認と却下を新しい順に並べ、その場で開く。
 *
 * @param reloadKey 承認待ちが変わったら読み直す（判断した直後に、ここへ移る）
 */
function DecidedApprovals({ reloadKey }: { reloadKey: string }) {
  // 50 件ずつのページで送る（第6.8節 原則 u14。前は 100 件で切っていた）
  const paged = usePaged((offset) => api.decidedApprovals(offset));
  const { reload } = paged;
  useEffect(() => { void reload(); }, [reloadKey, reload]);
  const items = paged.items;
  if (paged.error) return <p className="error">{describeError(paged.error, '読み込めませんでした')}</p>;
  if (!items || items.length === 0) return null;
  return (
    <>
      <h2 className="section-title">判断したもの</h2>
      <Pager page={paged.page} total={paged.total} onPage={paged.setPage} />
      {items.map((a) => <DecidedRow key={a.id} item={a} />)}
      {items.length > 10 && <Pager page={paged.page} total={paged.total} onPage={paged.setPage} />}
    </>
  );
}

/** 判断したもの 1 件。開くと、何を承認したか・どのように承認したか・実際に行ったことを出す。 */
function DecidedRow({ item }: { item: DecidedApprovalView }) {
  const [open, setOpen] = useState(false);
  const approved = item.decision === 'approved';
  return (
    <div className={`card fold-row${open ? ' open' : ''}`}>
      <button className="fold-head approval-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        <Icon name={open ? 'caret-down' : 'caret-right'} className="nav-caret" />
        <strong>{item.agentName}</strong>
        <span className={`status ${approved ? 'completed' : 'failed'}`}>{approved ? '承認' : '却下'}</span>
        {item.requestedBy && <span className="muted small who">{item.requestedBy}さんの依頼</span>}
        <span className="muted small tail">{when(item.decidedAt)}</span>
      </button>
      {open && (
        <div className="fold-body decided">
          <p className="small">
            <strong>{approved ? '承認しました' : '却下しました'}</strong>（{when(item.decidedAt)}）
            {item.comment && <>　{approved ? 'コメント' : '理由'}: {item.comment}</>}
          </p>
          <h4>実際に行ったこと</h4>
          {!approved ? <p className="muted small">行っていません（却下したため）</p>
            : item.done.length === 0 ? <p className="muted small">社外への送信や書き込みはありません</p>
            : (
              <ul className="done-list small">
                {item.done.map((d, i) => (
                  <li key={i}>
                    <Markdown text={d.text} />
                    {d.link && <a href={d.link} target="_blank" rel="noreferrer">開く</a>}
                    {d.error && <span className="error small">失敗: {d.error}</span>}
                  </li>
                ))}
              </ul>
            )}
          <h4>{approved ? '承認' : '却下'}したときの画面</h4>
          <div className="reply"><Markdown text={item.present} lineBreaks /></div>
          <a className="btn ghost small" href={`/runs/${encodeURIComponent(item.runId)}${location.search}`}>実行の詳細を開く</a>
        </div>
      )}
    </div>
  );
}

/** 判断した日時（日本の書き方）。 */
function when(at: string | null): string {
  return at ? new Date(at).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
}

/**
 * 承認の依頼 1 件（仕様書 第6.2.4節）。**その場で開く。**
 *
 * @remarks
 * **判断のボタンは、開いたときにだけ出す。** 中身を見ずに押せてしまうと、
 * 承認が形だけのものになる（不変則 I-11 と同じ考え方）。
 * 1 件目は開いた状態で出す。ほとんどの場合、判断するのはその 1 件だからである。
 *
 * **却下するときは、理由を書く欄を出す**（第6.2.4.1節）。書かなくても却下できる。欄は「却下する」を押したときにだけ出し、
 * 承認する人の画面をふさがない。
 */
export function ApprovalRow({ approval, onDecided, defaultOpen = false }: {
  approval: ApprovalView;
  /** 判断が済んだら呼ぶ（一覧を読み直す）。 */
  onDecided: () => void;
  /** 開いた形で出す（秘書の会話の中では、いま判断するものなので開いておく。仕様書 第47.5節）。 */
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** 却下の理由。`null` は、まだ「却下する」を押していない。 */
  const [reason, setReason] = useState<string | null>(null);
  const first = firstLine(approval.present);
  const ask = rejectReasonField(approval);

  async function decide(decision: 'approved' | 'rejected') {
    setBusy(true);
    setError(null);
    try {
      await api.decide(approval.id, decision, decision === 'rejected' ? reason?.trim() || undefined : undefined);
      onDecided();
    } catch (e) {
      setError(describeError(e, decision === 'approved' ? '承認できませんでした' : '却下できませんでした'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={`card fold-row${open ? ' open' : ''}`}>
      <button className="fold-head approval-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        <Icon name={open ? 'caret-down' : 'caret-right'} className="nav-caret" />
        <strong>{approval.agentName ?? '承認の依頼'}</strong>
        {approval.requestedBy && <span className="muted small who">{approval.requestedBy}さんの依頼</span>}
        <span className="muted small about">{first}</span>
        <span className="muted small tail">{ago(approval.createdAt)}</span>
      </button>
      {open && (
        <div className="fold-body">
          <div className="reply"><Markdown text={approval.present} lineBreaks /></div>
          {approval.surveyBatchId && <SurveyRecipients batchId={approval.surveyBatchId} disabled={busy} />}
          <p className="muted small">
            {approval.approverUserId ? 'あなたの依頼です'
              : `承認できる役割: ${approval.approverRole.map(roleLabel).join('・')}`}
          </p>
          {reason === null ? (
            <>
              <button className="btn" disabled={busy} onClick={() => void decide('approved')}>承認する</button>{' '}
              <button className="btn danger" disabled={busy} onClick={() => setReason('')}>却下する</button>
            </>
          ) : (
            <div className="field reject-reason">
              <label>
                {ask.label}
                <textarea
                  autoFocus rows={2} maxLength={REJECT_REASON_MAX} value={reason} placeholder={ask.placeholder}
                  disabled={busy} onChange={(e) => setReason(e.target.value)}
                />
              </label>
              <button className="btn danger" disabled={busy} onClick={() => void decide('rejected')}>却下する</button>{' '}
              <button className="btn ghost" disabled={busy} onClick={() => setReason(null)}>戻る</button>
            </div>
          )}
          {error && <p className="error small">{error}</p>}
        </div>
      )}
    </div>
  );
}

/** 満足度を聞くメールの送る相手（仕様書 第60.19.5節）。印を外した人には送らない。 */
function SurveyRecipients({ batchId, disabled }: { batchId: string; disabled: boolean }) {
  const [items, setItems] = useState<CrmSurveyRecipient[]>([]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api.crm.surveyRecipients(batchId).then((r) => setItems(r.items)).catch((e) => setError(describeError(e, '送る相手を読めませんでした')));
  }, [batchId]);
  const toggle = (id: string, removed: boolean) => {
    api.crm.removeSurveyRecipient(batchId, id, removed)
      .then(() => { setError(null); setItems((list) => list.map((x) => (x.id === id ? { ...x, removed } : x))); })
      .catch((e) => setError(describeError(e, '変えられませんでした')));
  };
  return (
    <fieldset className="survey-to small">
      <legend>送る相手（{items.filter((x) => !x.removed).length} 人）</legend>
      {items.map((x) => (
        <label key={x.id} className="check">
          <input type="checkbox" checked={!x.removed} disabled={disabled} onChange={(e) => toggle(x.id, !e.target.checked)} />
          <span>{x.account}{x.name && x.name !== x.account ? ` ${x.name}様` : ''} <span className="muted">{x.email}</span></span>
        </label>
      ))}
      {error && <p className="error">{error}</p>}
    </fieldset>
  );
}

/** 何の承認かを 1 行で示す。開く前に、どれを開くかが分かるようにする。 */
function firstLine(text: string): string {
  const line = text.split('\n').map((x) => x.trim()).find(Boolean) ?? '';
  return line.length > 40 ? `${line.slice(0, 40)}…` : line;
}

/** 依頼からの経過。長く待たせているものが分かる。 */
function ago(at: string): string {
  const min = Math.max(0, Math.round((Date.now() - new Date(at).getTime()) / 60000));
  if (min < 60) return `${min} 分前`;
  const h = Math.round(min / 60);
  return h < 24 ? `${h} 時間前` : `${Math.round(h / 24)} 日前`;
}

/** 起動経路の呼び名。記録に無ければ「—」。 */
export function originLabel(origin: string | null): string {
  return (JOB_ORIGIN_LABELS as Record<string, string>)[origin ?? ''] ?? origin ?? '—';
}

/** ステップと実行の状態を、利用者向けの言葉に直す（仕様書 原則 u1）。 */
export function statusLabel(status: string): string {
  const table: Record<string, string> = {
    queued: '待機中',
    running: '実行中',
    awaiting_approval: '承認待ち',
    awaiting: '承認待ち',
    completed: '完了',
    succeeded: '完了',
    failed: '失敗',
    cancelled: '中止',
    rejected: '却下',
    expired: '期限切れ',
  };
  return table[status] ?? status;
}

/** 点検の記録の指摘（エンジンの `ReviewFinding` と同じ形。画面では読むだけ）。 */
interface ShownFinding {
  index: number; kind: string; weight: string; answerQuote: string; sourceQuote: string; reason: string;
}

const FINDING_KIND: Record<string, string> = { confirmed: '確か', fix: '直すべき', missed: '見落とし', unknown: '判断できない' };

/**
 * 点検の記録（仕様書 第55.13.5節）。別の AI の点検と、作業の役の直しを 1 回ずつ並べる。点検しない業務では何も出さない。
 *
 * @remarks 閉じた「点検の記録」の中に置く。指摘ごとの判定・引用・直したか・作業の役の返答を出す。使ったモデルと費用は、デバッグモードのときだけ出す
 */
export function ReviewRecord({ steps }: { steps: RunStep[] }) {
  const rows = steps.filter((s) => s.kind === 'review' || s.kind === 'revise');
  if (rows.length === 0) return null;
  const yen = (v: unknown) => (debugMode() && typeof v === 'number' ? `${v.toFixed(1)} 円` : '');
  return (
    <>
      {rows.map((s) => {
        const o = (s.output ?? {}) as {
          ok?: boolean; error?: string; findings?: ShownFinding[] | number[]; models?: string[]; costJpy?: number;
          replies?: { index: number; fixed: boolean; reason: string }[]; revision?: number; dropped?: number; redacted?: boolean;
        };
        if (o.redacted) return <p key={s.id} className="muted small">{s.kind === 'review' ? '点検' : '直し'}: 中身を消去済み</p>;
        if (s.kind === 'revise') {
          return (
            <div key={s.id} className="small">
              <p>直し（{o.revision ?? ''} 回目）{o.ok === false ? `: 直せませんでした（${o.error ?? ''}）` : ''} <span className="muted">{yen(o.costJpy)}</span></p>
              {(o.replies ?? []).length > 0 && (
                <ul>{o.replies!.map((r) => <li key={r.index}>指摘 {r.index}: {r.fixed ? '直した' : `直さない（${r.reason}）`}</li>)}</ul>
              )}
            </div>
          );
        }
        const findings = (o.findings ?? []) as ShownFinding[];
        return (
          <div key={s.id} className="small">
            <p>
              点検{o.ok === false ? `: 行えませんでした（${o.error ?? ''}）` : ''}{' '}
              <span className="muted">{[debugMode() ? o.models?.join('・') : '', yen(o.costJpy), o.dropped ? `引用が見つからず採らなかった指摘 ${o.dropped}` : ''].filter(Boolean).join('・')}</span>
            </p>
            {findings.length > 0 && (
              <ul>
                {findings.map((f) => (
                  <li key={f.index}>
                    {f.index}. {FINDING_KIND[f.kind] ?? f.kind}{f.weight === 'note' && f.kind !== 'confirmed' ? '（気になる）' : ''}: {f.reason}
                    {f.answerQuote && <div className="muted">答え: 「{f.answerQuote}」</div>}
                    {f.sourceQuote && <div className="muted">元の文書: 「{f.sourceQuote}」</div>}
                  </li>
                ))}
              </ul>
            )}
          </div>
        );
      })}
    </>
  );
}

/**
 * 業務の実行の根拠（仕様書 第6.2節、ADR-0020）。
 *
 * @remarks
 * **実行の詳細の画面に置く。** 会話ペインには置かない。秘書の答えの根拠と並ぶと、
 * どちらの話かが読み取れなくなる。
 */
export function Evidence({ steps }: { steps: RunStep[] }) {
  const calls = steps.flatMap((s) => {
    const out = s.output as { tools?: { name: string; risk?: string }[] } | null;
    return (out?.tools ?? []).map((t) => ({ step: s.stepId, name: t.name, risk: t.risk }));
  });
  // 保存期間を過ぎて中身を消した実行（仕様書 第14.3.2節）。ツールの名前だけが残っている
  const redacted = steps.find((s) => (s.output as { redacted?: boolean } | null)?.redacted);
  const note = redacted && (
    <p className="muted small">
      {(redacted.output as { reason?: string }).reason === 'disconnect'
        ? '連携解除により中身を消去済み'
        : '保存期間切れで中身を消去済み'}
    </p>
  );
  if (calls.length === 0) return <>{note}<p className="muted">まだ根拠はありません。</p></>;
  return (
    <>
    {note}
    <dl className="kv">
      {calls.map((c, i) => (
        <div key={i} style={{ display: 'contents' }}>
          <dt>{c.step}</dt>
          <dd>{c.name}{c.risk ? `（${c.risk}）` : ''}</dd>
        </div>
      ))}
    </dl>
    </>
  );
}
