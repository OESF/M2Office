/**
 * @file `@m2office/shared` の公開窓口。画面・API・ワーカーが共通で使う型と定数を書き出す。
 *
 * 実装（ドメインロジック）は `@m2office/core` に置き、ここには含めない。
 *
 * @see 仕様書 第20.5節 リポジトリ構成
 */

export * from './types/agent.js';
export * from './types/privacy.js';
export * from './types/run.js';
export * from './types/tenant.js';
export * from './types/audit.js';
export * from './types/schedule.js';
export * from './types/approval.js';
export * from './types/settings.js';
export * from './types/access.js';
export * from './types/cards.js';
export * from './types/notice.js';
export * from './types/memo.js';
export * from './types/exports.js';
export * from './types/inventory.js';
export * from './types/apps.js';
export * from './types/hr.js';
export * from './types/signage.js';
export * from './types/web-columns.js';
export * from './types/inquiries.js';
export * from './types/site-chat.js';
export * from './types/competitors.js';
export * from './types/announcements.js';
export * from './types/contracts.js';
export * from './types/sales-docs.js';
export * from './types/mail.js';
export * from './types/tax.js';
export * from './types/law-watch.js';
export * from './types/reservations.js';
export * from './types/subsidies.js';
export * from './types/decisions.js';
export * from './types/print-designs.js';
export * from './types/library.js';
export * from './types/reception.js';
export * from './types/expenses.js';
export * from './types/crm.js';
export * from './types/accounting.js';
export * from './types/accounting-accounts.js';
export * from './types/accounting-closing.js';
export * from './types/accounting-sole.js';
export * from './types/accounting-return.js';
export * from './types/accounting-corporate.js';
export * from './types/accounting-outlook.js';
export * from './types/accounting-tax.js';
export * from './types/accounting-deadlines.js';
export * from './types/accounting-details.js';
export * from './types/site-updates.js';
export * from './types/company-design.js';
export * from './types/members.js';
export * from './types/web-review.js';
export * from './types/effect.js';
export * from './types/runtime.js';
export * from './types/slide-designs.js';
export * from './types/slide-decks.js';
export * from './types/google-apis.js';
export * from './types/deliveries.js';
export * from './text/internal-ids.js';
export * from './text/paths.js';
export * from './text/agent-name.js';
export * from './text/crew-files.js';
export * from './text/crew-icons.js';
