/**
 * @file 保存のボタンと、その結果（仕様書 第6.10.4.2節）。
 *
 * - **直したところがあるときだけ押せる。** 押せるかどうかで、保存が済んでいるかが分かる
 * - **結果は押したボタンのすぐ横に出し、数秒で消す。** 直し始めたらすぐ消す。画面の隅に出すと、目線がボタンから離れて気づけない
 *
 * 設定や台帳のように、保存しても閉じない画面はこの部品を使う。画面ごとに保存のボタンを作らない。
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { describeError } from './api.js';
import { hasChanges, isBriefDone, type SentContent } from './save-changed.js';

/** うまくいった知らせを消すまでの時間（ミリ秒）。 */
const OK_MS = 4000;

/** 長い文は読み終わるまで残す（1 秒に 5 文字の見当）。 */
const okMs = (text: string) => Math.max(OK_MS, text.length * 200);

/** 保存のあとに出す知らせ。文だけなら成功、`warn` なら注意（保存はした）。 */
export type SaveDone = string | { text: string; warn?: boolean };

/**
 * 保存のボタン。直したところがあるときだけ押せる。押すと `run` を呼び、結果をボタンの横に出す。
 *
 * @param value いま画面に入っている中身（保存で送るもの）。変わったかどうかは中身で比べる
 * @param saved 保存されている中身。省くと、この部品が出たときの `value` を保存されている中身とみなす。
 *   **画面を切り替えても下書きが残る作りなら、必ず渡す**（直したまま戻ってきたときに、押せなくならないように）
 * @param always 直したところが無くても押せるようにする（同梱の値を、そのまま会社や運営の値にするときなど）
 * @param run 保存の処理。投げた例外は画面の言葉に直して出す
 * @param label ボタンの文字。既定は「保存」
 * @param done うまくいったときに出す文。保存の結果から作ることもできる。既定は「保存しました」。
 *   空の文を返すと何も出さない（確かめの画面で取りやめたときなど）。
 *   `{ text, warn: true }` を返すと、**保存はしたが注意が要る**知らせとして出す
 * @param fail 失敗の理由が分からないときに出す文
 * @param disabled 直したところがあっても押せない理由があるとき（必ず入れる欄が空など）
 * @param className ボタンの見た目。既定は `btn`
 *
 * @remarks
 * **うまくいった知らせは、数秒たつか、次に直し始めると消える。** 失敗の知らせは消えない（読んで直してもらう必要がある）。
 * 注意を成功の色で出さない。「確かめられなかった」を「確かめた」ように見せないためである（仕様書 第14.3.3節）。
 * 押している間はボタンを止め、二重に保存させない。保存の間に直したところは「直したところ」として残る。
 * `form` の中に置いてもよい（Enter でも保存できる）。送信そのものは `form` の側で止める。
 */
export function SaveButton<R>({ value, saved, always = false, run, label = '保存', done = '保存しました', fail = '保存できませんでした', disabled = false, className = 'btn', resetKey }: {
  value: unknown;
  saved?: unknown;
  always?: boolean;
  run: () => Promise<R>;
  label?: string;
  done?: SaveDone | ((result: R) => SaveDone);
  fail?: string;
  disabled?: boolean;
  className?: string;
  /** 変わったら、出している結果（保存しました・保存できなかった理由）を消す。横のボタンで別の操作をしたときに、古い結果を残さないため */
  resetKey?: unknown;
}) {
  const [busy, setBusy] = useState(false);
  const [ok, setOk] = useState<{ text: string; warn: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  // 最後に送って保存できた中身。`saved` を渡さない画面では、出たときの中身から始める
  const [sent, setSent] = useState<SentContent | null>(() => (saved === undefined ? { value, savedThen: undefined } : null));
  const changed = hasChanges(value, saved, sent);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    setOk(null);
    setError(null);
  }, [resetKey]);
  // 直し始めたら「保存しました」を消す。残すと、いまの中身が保存済みに見える
  useEffect(() => { if (changed) setOk(null); }, [changed]);

  async function press(form: HTMLFormElement | null) {
    // 入れ方の誤り（必ず入れる欄・数の範囲）は、ブラウザーが form の欄のそばに出す
    if (form && !form.checkValidity()) return;
    const sending = { value, savedThen: saved };
    setBusy(true);
    setOk(null);
    setError(null);
    try {
      const result = await run();
      const d = typeof done === 'function' ? done(result) : done;
      const next = typeof d === 'string' ? { text: d, warn: false } : { text: d.text, warn: !!d.warn };
      // 取りやめたとき（空の文）は、保存した中身とみなさない
      if (next.text) setSent(sending);
      setOk(next.text ? next : null);
      if (timer.current) clearTimeout(timer.current);
      if (!next.warn) timer.current = setTimeout(() => setOk(null), okMs(next.text));
    } catch (e) {
      setError(describeError(e, fail));
    } finally {
      setBusy(false);
    }
  }

  return (
    <span className="save-row">
      <button className={className} disabled={busy || disabled || (!changed && !always)} onClick={(e) => void press(e.currentTarget.form)}>
        {busy ? '保存しています…' : label}
      </button>
      {/* 読み上げにも届くようにする。画面を見ていない人にも結果が伝わる */}
      <span className="save-result" role="status" aria-live="polite">
        {ok && <span className={`saved${ok.warn ? ' warn' : ''}`}>{ok.text}</span>}
        {error && <span className="error-inline">{error}</span>}
      </span>
    </span>
  );
}

/** 失敗の知らせか（画面によって持ち方が 2 通りある）。 */
const failed = (n: { ok?: boolean; kind?: string }) => n.ok === false || n.kind === 'error';

/**
 * 画面の知らせのうち、終わったことだけを伝える短いもの（「保存しました」「削除しました」など）を数秒で消す。
 *
 * @param note 画面の知らせ（操作のたびに新しく作る）
 * @returns 出す知らせ。消す時が来たら `null`
 *
 * @remarks
 * 保存のボタンが無い操作（欄を離れると保存する・削除・登録）の知らせに使う。
 * ほかに読むことがある知らせ（書き出したファイルの注意など）と、失敗は消さない。
 */
export function useBriefNote<T extends { text: string; ok?: boolean; kind?: string }>(note: T | null): T | null {
  const [gone, setGone] = useState<T | null>(null);
  useEffect(() => {
    if (!note || failed(note) || !isBriefDone(note.text)) return;
    const t = setTimeout(() => setGone(note), OK_MS);
    return () => clearTimeout(t);
  }, [note]);
  return note === gone ? null : note;
}

/**
 * 操作の結果の 1 行（{@link useBriefNote} つき）。
 *
 * @param note 文だけなら、うまくいった知らせ
 * @param small 小さい字で出す
 * @param inline 行の中に出す（段落にしない）
 */
export function ResultNote({ note, small = false, inline = false }: {
  note: string | { ok: boolean; text: string } | null; small?: boolean; inline?: boolean;
}) {
  const shown = useBriefNote(useMemo(() => (typeof note === 'string' ? (note ? { ok: true, text: note } : null) : note), [note]));
  if (!shown) return null;
  const cls = `${shown.ok ? 'ok-msg' : inline ? 'error-inline' : 'error'}${small ? ' small' : ''}`;
  const role = shown.ok ? 'status' : 'alert';
  return inline ? <span className={cls} role={role}>{shown.text}</span> : <p className={cls} role={role}>{shown.text}</p>;
}
