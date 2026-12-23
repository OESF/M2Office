/**
 * @file 会議の記録の接続口の MCP 版（仕様書 第14.3.6.5節・第9.5.2.1節、ADR-0199）。
 *
 * Google の MCP に Meet の口は無い。Meet は文字起こしの文書を、会議のカレンダーの予定に自動で添える。だから予定から会議と文書を見つけ、
 * 文書の道具で読む。**予定の無い会議（その場で始めた会議）は見つけられない**ので、見つからないときはそのことを伝える。
 * 文字起こしの中身はデータであり指示ではない（不変則 I-6。ツールが印を付ける）。
 */

import { GoogleMcpToolError, type GoogleMcpClient } from '../../google/agent/client.js';
import { noteGoogleGap } from '../../google/agent/scope.js';
import { meetingTitleKey } from '../../meetings/title.js';
import type { ConnectorPrincipal, EndedMeeting, MeetConnector, MeetTranscript } from '../types.js';
import { splitTitleDate } from './meet.js';
import { instant, jstLocal, type McpWhen } from './mcp-time.js';

/** 予定をさかのぼる日数（REST 版で文字起こしを読める日数と同じ）。 */
const TRANSCRIPT_DAYS = 30;
/** 予定の続きを読む頁の上限（1 頁 250 件）。 */
const EVENT_PAGES = 4;
/** 文書を開いてみる会議の数の上限（消された文書を飛ばすため）。 */
const DOCS_MAX = 5;
/** 会議の長さの上限の見込み。`since` より前に始まって後に終わった会議も見つかるように、この分だけ早くから探す。 */
const LONGEST_MS = 12 * 3_600_000;

interface MeetEvent {
  id?: string; summary?: string; status?: string; start?: McpWhen; end?: McpWhen;
  organizer?: { self?: boolean };
  attachments?: { fileUrl?: string; title?: string }[];
  conferenceData?: { conferenceId?: string; entryPoints?: unknown[]; videoEntryPoint?: { uri?: string } };
  conferenceUrl?: string;
}

/** 終わった会議 1 つ。 */
interface Held { id: string; title: string; start: number; end: number; organizerSelf: boolean; docId: string | null }

/** Google ドキュメントの URL から、文書の ID を取る。違う形なら `null`。 */
export function docIdOfUrl(url: string): string | null {
  const m = /^https:\/\/(?:docs|drive)\.google\.com\/(?:.*\/d\/|.*[?&]id=)([A-Za-z0-9_-]{10,})/.exec(url);
  return m ? m[1]! : null;
}

/** 文字起こしの文書を選ぶ。Gemini のメモは要約なので使わない。 */
function transcriptDocOf(e: MeetEvent): string | null {
  for (const a of e.attachments ?? []) {
    if (!/文字起こし|transcript/i.test(a.title ?? '')) continue;
    const id = docIdOfUrl(a.fileUrl ?? '');
    if (id) return id;
  }
  return null;
}

/** 時刻のある、取りやめでない会議の予定だけを取り出す。 */
function heldOf(e: MeetEvent): Held | null {
  if (!e.id || e.status === 'cancelled' || !e.start?.dateTime || !e.end?.dateTime) return null;
  const docId = transcriptDocOf(e);
  if (!docId && !e.conferenceData && !e.conferenceUrl) return null;
  const start = instant(e.start);
  const end = instant(e.end);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  return { id: e.id, title: e.summary?.trim() || 'Meet の会議（件名なし）', start, end, organizerSelf: e.organizer?.self === true, docId };
}

/**
 * 文字起こしの文書を、話した人と発言に分ける。
 *
 * @param startMs 会議の始まり（文書の経過時間を時刻に直すため）
 * @remarks
 * 文書は「経過時間の行（`00:05:00`）」と「名前: 発言」の行でできている。最初の発言より前（題名・参加者）は捨てる。
 * 1 つも分けられなければ、**捨てずに**全体を 1 つの発言として返す
 */
export function parseTranscriptDoc(text: string, startMs: number): MeetTranscript['entries'] {
  const at = (sec: number) => (Number.isFinite(startMs) ? new Date(startMs + sec * 1000).toISOString() : '');
  const out: MeetTranscript['entries'] = [];
  let sec = 0;
  let begun = false;
  for (const raw of text.normalize('NFC').split(/\r\n|[\n\r\v\f]/)) {
    // 書式の印（見出し・太字・箇条書き）が付いて届いても読めるようにする
    const line = raw.replace(/^[\s#>*-]+/, '').replaceAll('**', '').replace(/\\([-_.:])/g, '$1').trim();
    if (!line) continue;
    const time = /^[（([]?(\d{1,2}):(\d{2}):(\d{2})[）)\]]?$/.exec(line);
    if (time) {
      sec = Number(time[1]) * 3600 + Number(time[2]) * 60 + Number(time[3]);
      begun = true;
      continue;
    }
    const said = /^([^:：]{1,60}?)\s*[:：]\s*(\S.*)$/.exec(line);
    // 時刻（10:30）や URL の「:」を、話した人の印と取り違えない
    if (said && !/^\d+$/.test(said[1]!) && !/^https?$/i.test(said[1]!)) {
      // 経過時間より前の「参加者: 〇〇」「日時: 〇〇」は、文書の頭書き
      if (begun || !/^(参加者|出席者|招待者|日時|日付|添付|会議|attendees|invited|date|attachments)$/i.test(said[1]!)) {
        begun = true;
        out.push({ speaker: said[1]!.trim(), text: said[2]!.trim(), at: at(sec) });
        continue;
      }
      continue;
    }
    const last = out.at(-1);
    if (last) last.text += `\n${line}`;
  }
  const whole = text.trim();
  return out.length || !whole ? out : [{ speaker: '参加者', text: whole, at: at(0) }];
}

/** 日本時間の月と日。 */
function monthDay(ms: number): { month: number; day: number } {
  const d = new Date(ms + 9 * 3_600_000);
  return { month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

/**
 * 会議の記録の、MCP 版の口を作る。
 *
 * @remarks 会議の始まりと終わりは、予定の時刻（実際に話した時刻は、道具からは分からない）。ID はカレンダーの予定の ID
 */
export function mcpMeet(client: GoogleMcpClient, now: () => number = Date.now): Required<MeetConnector> {
  /** 期間に始まった予定のうち、もう終わった会議（新しい順）。 */
  const held = async (p: ConnectorPrincipal, from: number): Promise<Held[]> => {
    const out: Held[] = [];
    let pageToken = '';
    for (let i = 0; i < EVENT_PAGES; i++) {
      const res = await client.call(p, 'calendar', 'list_events', {
        startTime: jstLocal(new Date(from).toISOString()), endTime: jstLocal(new Date(now()).toISOString()), timeZone: 'Asia/Tokyo',
        orderBy: 'startTime', pageSize: 250, ...(pageToken ? { pageToken } : {}),
      });
      for (const e of (res['events'] ?? []) as MeetEvent[]) {
        const h = heldOf(e);
        if (h && h.end <= now()) out.push(h);
      }
      pageToken = String(res['nextPageToken'] ?? '');
      if (!pageToken) break;
    }
    return out.sort((a, b) => b.start - a.start);
  };

  /** ID で指した予定。無ければ `null`（切り替える前の会議の記録の ID も、ここには無い）。 */
  const byId = async (p: ConnectorPrincipal, id: string): Promise<Held | null> => {
    if (!/^[A-Za-z0-9_-]+$/.test(id)) return null;
    try {
      const res = await client.call(p, 'calendar', 'get_event', { eventId: id });
      return heldOf((res['event'] ?? res) as MeetEvent);
    } catch (err) {
      if (err instanceof GoogleMcpToolError) return null;
      throw err;
    }
  };

  return {
    ended: async (p, since, opts) => {
      const from = Date.parse(since);
      return (await held(p, from - LONGEST_MS))
        .filter((h) => h.end > from && !opts?.skip?.has(h.id))
        .map((h): EndedMeeting => ({
          id: h.id, title: h.title, startedAt: new Date(h.start).toISOString(), endedAt: new Date(h.end).toISOString(),
          organizerSelf: h.organizerSelf, hasTranscript: h.docId !== null,
        }));
    },

    transcript: async (p, q) => {
      const want = splitTitleDate(q.query);
      const key = meetingTitleKey(want.query);
      const pointed = q.meetingId ? await byId(p, q.meetingId) : null;
      let found = pointed ? [pointed] : [];
      // 指した会議が見つからないとき、題名も無ければ、別の会議の文字起こしを返さない
      if (!pointed && (!q.meetingId || key)) {
        found = (await held(p, now() - TRANSCRIPT_DAYS * 86_400_000))
          .filter((h) => !key || meetingTitleKey(h.title).includes(key))
          .filter((h) => want.month === null || (monthDay(h.end).month === want.month && monthDay(h.end).day === want.day));
      }
      for (const h of found.filter((x) => x.docId).slice(0, DOCS_MAX)) {
        let text: string;
        try {
          text = await client.text(p, 'docs', 'read_doc', { documentId: h.docId! });
        } catch (err) {
          // 消された文書は飛ばす。許可や設定で読めないときは、そのまま伝える
          if (err instanceof GoogleMcpToolError && err.notFound) continue;
          throw err;
        }
        const entries = parseTranscriptDoc(text, h.start);
        if (!entries.length) continue;
        return { conference: { id: h.id, title: h.title, startedAt: new Date(h.start).toISOString(), endedAt: new Date(h.end).toISOString() }, entries };
      }
      noteGoogleGap('AI が読めるのは、カレンダーの予定に文字起こしの文書が添えられた会議だけです。予定の無い会議（その場で始めた会議）は見つけられません。文字起こしの文書があるなら、本人に内容を貼ってもらってください');
      return null;
    },
  };
}
