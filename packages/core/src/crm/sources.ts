/**
 * @file お客様の記録の元（仕様書 第60.5.1節・第60.11節）。ほかの業務の置き場から、束ねるのと出来事を付けるのに要る形だけを読む。
 *
 * 写さずに読むだけにする（同じものを 2 か所に持たない。第60.3節の考え方 2）。使っていない業務の置き場は渡さなくてよい。
 * 名刺は会社で共有のものだけを読む（「自分だけ」の名刺はお客様の記録に出さない。第60.11節）。
 */

import type { ContactStore } from '../cards/store.js';
import type { ContractStore } from '../contracts/store.js';
import type { InquiryStore } from '../inquiries/store.js';
import type { ReceptionStore } from '../reception/store.js';
import type { SalesDocStore } from '../sales-docs/store.js';

/** 名刺の連絡先 1 人。 */
export interface CrmSourceContact {
  id: string;
  name: string;
  company: string;
  emails: string[];
  ownerUserId: string;
  /** 会社の代表の電話（携帯と FAX は入れない）と、名刺の住所（第60.18.7節）。 */
  officePhones?: string[];
  address?: string;
  /** 最後に名刺を交換した日（`YYYY-MM-DD`。分からなければ `null`）。 */
  receivedOn: string | null;
}

/** 販売の書類 1 通（見積書と納品書だけを使う）。 */
export interface CrmSourceDoc {
  id: string;
  kind: 'quote' | 'delivery';
  number: string;
  version: number;
  partyName: string;
  partyEmail: string;
  partyPerson: string;
  partyPhone?: string;
  partyAddress?: string;
  total: number;
  issuedOn: string;
  validUntil: string | null;
  outcome: 'won' | 'lost' | null;
  outcomeNote: string;
  orderId: string | null;
  subject: string;
  createdBy: string;
}

/** 受注 1 件。 */
export interface CrmSourceOrder {
  id: string;
  number: string;
  partyName: string;
  partyEmail: string;
  partyPerson: string;
  partyPhone?: string;
  partyAddress?: string;
  total: number;
  orderedOn: string | null;
  quoteId: string | null;
  cancelled: boolean;
  createdAt: string;
  createdBy: string;
}

/** 問い合わせ 1 件と、送った返事の時刻。 */
export interface CrmSourceInquiry {
  id: string;
  name: string;
  company: string;
  email: string;
  summary: string;
  status: 'open' | 'done' | 'dropped';
  firstAt: string;
  lastAt: string;
  receivedBy: string;
  replies: { id: string; sentAt: string; by: string }[];
}

/** 契約 1 件。 */
export interface CrmSourceContract {
  id: string;
  party: string;
  title: string;
  signedOn: string | null;
  endOn: string | null;
  noticeDeadline: string | null;
  autoRenew: boolean;
  status: 'active' | 'cancel_requested' | 'ended';
  ownerId: string;
  createdAt: string;
}

/** 来訪 1 件（来たものだけ）。 */
export interface CrmSourceVisit {
  id: string;
  company: string;
  name: string;
  email: string;
  arrivedAt: string;
  hostUserIds: string[];
}

/** お客様の記録の元。使っていない業務は省いてよい。 */
export interface CrmSources {
  contacts?(tenantId: string): Promise<CrmSourceContact[]>;
  docs?(tenantId: string): Promise<CrmSourceDoc[]>;
  orders?(tenantId: string): Promise<CrmSourceOrder[]>;
  /** 販売の書類の、取引先の覚えの名前（敬称・締め日・支払い条件は写さず、結ぶだけにする。第60.18.7節）。 */
  parties?(tenantId: string): Promise<{ name: string }[]>;
  inquiries?(tenantId: string): Promise<CrmSourceInquiry[]>;
  contracts?(tenantId: string): Promise<CrmSourceContract[]>;
  visits?(tenantId: string): Promise<CrmSourceVisit[]>;
  /** 配信を止めたアドレス（小文字。フォローのメールの下書きで除く）。 */
  optedOut?(tenantId: string, emails: string[]): Promise<Set<string>>;
}

/** 1 回に読む数の上限（暴走を止めるためだけに大きく置く）。 */
const READ_MAX = 20_000;
/** 返事を見る問い合わせ（新しい順）。 */
const INQUIRY_MAX = 2_000;
/** 来訪を読む期間（日）。 */
const VISIT_DAYS = 400;
/** 名刺を読む読み手（会社で共有の名刺だけを読むので、人には結ばない）。 */
const READER = 'system:crm';

/** 会社の記録の置き場から、お客様の記録の元を作る。 */
export function crmSourcesFrom(stores: {
  contacts?: ContactStore; salesDocs?: SalesDocStore; inquiries?: InquiryStore; contracts?: ContractStore; reception?: ReceptionStore;
  optedOut?: (tenantId: string, emails: string[]) => Promise<Set<string>>;
}): CrmSources {
  const out: CrmSources = {};
  const { contacts, salesDocs, inquiries, contracts, reception } = stores;
  if (contacts) {
    out.contacts = async (tenantId) => (await contacts.listContacts({ tenantId, userId: READER }, { scope: 'company', status: 'active', limit: READ_MAX }))
      .filter((c) => c.scope === 'company')
      .map((c) => ({ id: c.id, name: c.name, company: c.company, emails: c.emails.map((e) => e.toLowerCase()), ownerUserId: c.ownerUserId, receivedOn: c.lastReceivedOn,
        officePhones: c.phones.filter((p) => p.kind === 'main').map((p) => p.number), address: c.address }));
  }
  if (salesDocs) {
    out.docs = async (tenantId) => (await salesDocs.listDocs(tenantId, { status: 'issued', withSuperseded: true, limit: READ_MAX }))
      .filter((d) => d.kind === 'quote' || d.kind === 'delivery')
      .map((d) => ({
        id: d.id, kind: d.kind as 'quote' | 'delivery', number: d.number ?? '', version: d.version, partyName: d.party.name, partyEmail: d.party.email.toLowerCase(),
        partyPerson: d.party.person, partyPhone: d.party.phone, partyAddress: d.party.address, total: d.total, issuedOn: d.issuedOn, validUntil: d.validUntil ?? null, outcome: d.outcome ?? null,
        outcomeNote: d.outcomeNote ?? '', orderId: d.orderId, subject: d.subject ?? '', createdBy: d.createdBy,
      }));
    out.orders = async (tenantId) => (await salesDocs.listOrders(tenantId, { limit: READ_MAX }))
      .map((o) => ({
        id: o.id, number: o.number, partyName: o.party.name, partyEmail: o.party.email.toLowerCase(), partyPerson: o.party.person, partyPhone: o.party.phone, partyAddress: o.party.address, total: o.total,
        orderedOn: o.orderedOn, quoteId: o.quoteId, cancelled: o.cancelled, createdAt: o.createdAt, createdBy: o.createdBy,
      }));
    out.parties = async (tenantId) => (await salesDocs.listParties(tenantId)).map((p) => ({ name: p.name }));
  }
  if (inquiries) {
    out.inquiries = async (tenantId) => {
      const list = await inquiries.list(tenantId, { status: 'all', limit: INQUIRY_MAX });
      const res: CrmSourceInquiry[] = [];
      for (const i of list) {
        const replies = (await inquiries.replies(tenantId, i.id)).filter((r) => r.status === 'sent' && r.sentAt)
          .map((r) => ({ id: r.id, sentAt: r.sentAt!, by: r.createdBy }));
        res.push({
          id: i.id, name: i.from.name, company: i.from.company, email: i.from.email.toLowerCase(), summary: i.summary, status: i.status,
          firstAt: i.firstAt, lastAt: i.lastAt, receivedBy: i.receivedBy, replies,
        });
      }
      return res;
    };
  }
  if (contracts) {
    out.contracts = async (tenantId) => (await contracts.list(tenantId, { status: 'all', limit: READ_MAX }))
      .map((c) => ({
        id: c.id, party: c.party, title: c.title, signedOn: c.signedOn, endOn: c.endOn, noticeDeadline: c.noticeDeadline, autoRenew: c.autoRenew,
        status: c.status, ownerId: c.ownerId, createdAt: c.createdAt,
      }));
  }
  if (reception) {
    out.visits = async (tenantId) => {
      const to = new Date().toISOString();
      const from = new Date(Date.now() - VISIT_DAYS * 86_400_000).toISOString();
      return (await reception.listVisits(tenantId, { from, to })).filter((v) => v.status === 'arrived' && v.arrivedAt)
        .map((v) => ({ id: v.id, company: v.visitorCompany, name: v.visitorName, email: v.visitorEmail.toLowerCase(), arrivedAt: v.arrivedAt!, hostUserIds: v.hostUserIds }));
    };
  }
  if (stores.optedOut) out.optedOut = stores.optedOut;
  return out;
}
