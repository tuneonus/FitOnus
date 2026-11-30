import type { SqlExecutor } from '../../../database/transaction.js';
import type { ConsentRepository } from '../application/ports.js';
import type { ConsentRecord, ConsentSource, ConsentType } from '../domain/consent.js';

interface ConsentRow {
  consent_type: ConsentType;
  document_version: string;
  granted: boolean;
  recorded_at: Date;
}

const toRecord = (row: ConsentRow): ConsentRecord => ({
  type: row.consent_type,
  version: row.document_version,
  granted: row.granted,
  recordedAt: row.recorded_at,
});

export class PgConsentRepository implements ConsentRepository {
  constructor(private readonly db: SqlExecutor) {}

  async record(
    userId: string,
    entry: { type: ConsentType; version: string; granted: boolean; source: ConsentSource },
  ): Promise<ConsentRecord> {
    const { rows } = await this.db.query<ConsentRow>(
      `INSERT INTO member_consents (user_id, consent_type, document_version, granted, source)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING consent_type, document_version, granted, recorded_at`,
      [userId, entry.type, entry.version, entry.granted, entry.source],
    );
    return toRecord(rows[0]!);
  }

  async latest(userId: string): Promise<{ terms: ConsentRecord | null; healthData: ConsentRecord | null }> {
    const { rows } = await this.db.query<ConsentRow>(
      `SELECT DISTINCT ON (consent_type) consent_type, document_version, granted, recorded_at
       FROM member_consents
       WHERE user_id = $1
       ORDER BY consent_type, recorded_at DESC, id DESC`,
      [userId],
    );
    const byType = new Map(rows.map((row) => [row.consent_type, toRecord(row)]));
    return { terms: byType.get('terms') ?? null, healthData: byType.get('health_data') ?? null };
  }

  /** The auth module's registration port: the Terms version a new member accepted, in the signup transaction. */
  async recordSignupAcceptance(userId: string, version: string): Promise<void> {
    await this.record(userId, { type: 'terms', version, granted: true, source: 'signup' });
  }
}
