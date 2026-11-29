import type { SqlExecutor } from '../../../database/transaction.js';
import type { SystemNotice, SystemNotificationOutbox } from '../application/ports.js';

/**
 * Queues a server-generated notice for one member as an origin 'system' campaign, due now. The existing dispatcher
 * fans it out (respecting the member's category switch and account status) and delivers it with retries, so system
 * notices get the inbox row, push delivery and receipts that administrator campaigns get.
 *
 * Writes through the caller's executor: inside a unit of work the notice commits or rolls back with the change it
 * announces.
 */
export class PgSystemNotificationOutbox implements SystemNotificationOutbox {
  constructor(private readonly db: SqlExecutor) {}

  async enqueue(notice: SystemNotice): Promise<void> {
    await this.db.query(
      `INSERT INTO notification_campaigns
         (origin, created_by, title, body, category, destination, audience_type, audience_user_ids, status, scheduled_at)
       VALUES ('system', NULL, $1, $2, $3, $4, 'users', ARRAY[$5::uuid], 'scheduled', now())`,
      [notice.title, notice.body, notice.category, notice.destination, notice.userId],
    );
  }
}
