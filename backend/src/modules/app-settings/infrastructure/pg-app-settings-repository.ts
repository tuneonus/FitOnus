import type { SqlExecutor } from '../../../database/transaction.js';
import { BRAND } from '../../../config/brand.js';
import type { UnitOfWork } from '../../../shared/application/unit-of-work.js';
import { AppError } from '../../../shared/errors/app-error.js';
import type {
  AiUsageActionType,
  AiUsageReserveInput,
  AiUsageReserveResult,
  AiUsageStats,
  AppSettingKey,
  AppSettingRecord,
  AppSettingValueMap,
  PublicAppConfig,
} from '../domain/app-setting.js';
import type {
  GeminiConfigRecord,
  GeminiDailyTrendItem,
  GeminiFeatureUsage,
  GeminiModelInfo,
  GeminiModelUsage,
  GeminiUsageEvent,
  GeminiUsageSummary,
} from '../domain/gemini-config.js';
import type { AiAllowanceWindowUsage, AppSettingsRepository } from '../application/ports.js';

interface AppSettingRow {
  key: string;
  category: string;
  value: AppSettingValueMap[AppSettingKey];
  description: string | null;
  updated_by: string | null;
  updated_at: Date;
  version: number;
}

interface GeminiConfigRow {
  provider: string;
  encrypted_api_key: string | null;
  key_mask: string | null;
  previous_encrypted_api_key: string | null;
  previous_key_mask: string | null;
  default_model: string;
  fallback_model: string;
  coach_model: string;
  meal_photo_model: string;
  voice_meal_model: string;
  workout_generator_model: string;
  version: number;
  updated_by: string | null;
  updated_at: Date | string;
}

interface GeminiUsageEventRow {
  id: string;
  request_id: string;
  user_id: string | null;
  feature: string;
  model: string;
  status: 'success' | 'failed' | 'rate_limited' | 'timeout';
  input_tokens: number;
  output_tokens: number;
  cached_tokens: number;
  total_tokens: number;
  estimated_cost_usd: string | number;
  duration_ms: number;
  error_category: string | null;
  provider_request_id: string | null;
  created_at: Date | string;
}

function getTypedSetting<K extends AppSettingKey>(
  map: Map<string, AppSettingValueMap[AppSettingKey]>,
  key: K,
  fallback: AppSettingValueMap[K],
): AppSettingValueMap[K] {
  const found = map.get(key);
  return (found as AppSettingValueMap[K] | undefined) ?? fallback;
}

/** Today's UTC day. AI usage days are UTC days; CURRENT_DATE would follow the session time zone. */
const UTC_TODAY_SQL = `(now() AT TIME ZONE 'UTC')::date`;
/** The given UTC day parameter, or today's UTC day when it is NULL. */
const usageDaySql = (param: string): string => `COALESCE(${param}::date, ${UTC_TODAY_SQL})`;

export class PgAppSettingsRepository implements AppSettingsRepository {
  /**
   * `uow` MUST run on the same `Database` instance as `db`: `reserveAiUsage` relies on
   * `db.query` joining the unit-of-work transaction so its advisory lock is held until commit.
   */
  constructor(
    private readonly db: SqlExecutor,
    private readonly uow: UnitOfWork,
  ) {}

  private mapRow(row: AppSettingRow): AppSettingRecord {
    return {
      key: row.key as AppSettingKey,
      category: row.category,
      value: row.value,
      description: row.description,
      updatedBy: row.updated_by,
      updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : String(row.updated_at),
      version: row.version,
    };
  }

  async getAllSettings(): Promise<AppSettingRecord[]> {
    const res = await this.db.query<AppSettingRow>(
      `SELECT key, category, value, description, updated_by, updated_at, version
       FROM app_settings
       ORDER BY category, key`,
    );
    return res.rows.map((r) => this.mapRow(r));
  }

  async getSettingByKey<K extends AppSettingKey>(key: K): Promise<AppSettingRecord<K> | null> {
    const res = await this.db.query<AppSettingRow>(
      `SELECT key, category, value, description, updated_by, updated_at, version
       FROM app_settings
       WHERE key = $1`,
      [key],
    );
    if (res.rows.length === 0) return null;
    return this.mapRow(res.rows[0]!) as AppSettingRecord<K>;
  }

  async updateSetting<K extends AppSettingKey>(
    key: K,
    value: AppSettingValueMap[K],
    expectedVersion?: number,
    updatedBy?: string,
  ): Promise<AppSettingRecord<K>> {
    if (expectedVersion !== undefined) {
      const res = await this.db.query<AppSettingRow>(
        `UPDATE app_settings
         SET value = $1, version = version + 1, updated_by = $2, updated_at = NOW()
         WHERE key = $3 AND version = $4
         RETURNING key, category, value, description, updated_by, updated_at, version`,
        [JSON.stringify(value), updatedBy ?? null, key, expectedVersion],
      );

      if (res.rows.length === 0) {
        // Check if key exists to distinguish 404 from 409
        const existsRes = await this.db.query<{ version: number }>(
          `SELECT version FROM app_settings WHERE key = $1`,
          [key],
        );
        if (existsRes.rows.length === 0) {
          throw new AppError('not_found', 'NOT_FOUND', `Setting '${key}' was not found.`);
        }
        throw new AppError(
          'conflict',
          'VERSION_CONFLICT',
          `Setting '${key}' has been modified by another administrator (current version ${existsRes.rows[0]!.version}, expected ${expectedVersion}). Please refresh and try again.`,
        );
      }
      return this.mapRow(res.rows[0]!) as AppSettingRecord<K>;
    }

    const res = await this.db.query<AppSettingRow>(
      `UPDATE app_settings
       SET value = $1, version = version + 1, updated_by = $2, updated_at = NOW()
       WHERE key = $3
       RETURNING key, category, value, description, updated_by, updated_at, version`,
      [JSON.stringify(value), updatedBy ?? null, key],
    );

    if (res.rows.length === 0) {
      throw new AppError('not_found', 'NOT_FOUND', `Setting '${key}' was not found.`);
    }

    return this.mapRow(res.rows[0]!) as AppSettingRecord<K>;
  }

  async getPublicConfig(): Promise<PublicAppConfig> {
    const all = await this.getAllSettings();
    const map = new Map<string, AppSettingValueMap[AppSettingKey]>(all.map((s) => [s.key, s.value]));

    const maintenance = getTypedSetting(map, 'app.maintenance', {
      enabled: false,
      message: `${BRAND.productName} is currently undergoing scheduled maintenance. Please check back shortly.`,
      expectedEndTime: null,
    });

    const minVersion = getTypedSetting(map, 'app.min_version', {
      androidMinVersion: '1.0.0',
    });

    const forceUpdate = getTypedSetting(map, 'app.force_update', {
      enabled: false,
      updateMessage: `A new version of ${BRAND.productName} is required to continue.`,
      storeUrl: '',
    });

    const support = getTypedSetting(map, 'app.support', {
      email: '',
      website: '',
      contactInfo: '',
    });

    const legal = getTypedSetting(map, 'app.legal', {
      privacyPolicyUrl: '',
      termsOfServiceUrl: '',
    });

    const features = getTypedSetting(map, 'features.flags', {
      aiCoach: true,
      mealPhotoScanner: true,
      voiceMealEntry: true,
      workoutGenerator: true,
    });

    const aiLimits = getTypedSetting(map, 'ai.limits', {
      dailyGlobalLimit: 50,
      coachChatDailyLimit: 20,
      mealPhotoDailyLimit: 10,
      voiceMealDailyLimit: 10,
      workoutGeneratorDailyLimit: 10,
    });

    return {
      maintenance,
      minVersion,
      forceUpdate,
      support,
      legal,
      features,
      aiLimits,
    };
  }

  async getTodayAiUsageStats(): Promise<AiUsageStats> {
    const res = await this.db.query<{
      today_total_requests: number;
      today_active_ai_users: number;
    }>(
      `SELECT
         COALESCE(SUM(request_count), 0)::int AS today_total_requests,
         COUNT(DISTINCT user_id)::int AS today_active_ai_users
       FROM user_ai_usage
       WHERE usage_date = ${UTC_TODAY_SQL}`,
    );

    const breakdownRes = await this.db.query<{
      action_type: AiUsageActionType;
      total: number;
    }>(
      `SELECT
         action_type,
         COALESCE(SUM(request_count), 0)::int AS total
       FROM user_ai_usage
       WHERE usage_date = ${UTC_TODAY_SQL}
       GROUP BY action_type`,
    );

    const breakdown: Record<AiUsageActionType, number> = {
      coach_chat: 0,
      meal_photo: 0,
      voice_meal: 0,
      workout_generator: 0,
    };

    for (const r of breakdownRes.rows) {
      if (r.action_type in breakdown) {
        breakdown[r.action_type] = r.total;
      }
    }

    const row = res.rows[0];
    return {
      todayTotalRequests: row?.today_total_requests ?? 0,
      todayActiveAiUsers: row?.today_active_ai_users ?? 0,
      breakdownByAction: breakdown,
    };
  }

  async getUserTodayAiUsage(userId: string, actionType: AiUsageActionType): Promise<number> {
    const res = await this.db.query<{ request_count: number }>(
      `SELECT request_count
       FROM user_ai_usage
       WHERE user_id = $1 AND usage_date = ${UTC_TODAY_SQL} AND action_type = $2`,
      [userId, actionType],
    );
    return res.rows[0]?.request_count ?? 0;
  }

  async reserveAiUsage(input: AiUsageReserveInput): Promise<AiUsageReserveResult> {
    const { userId, actionType, actionLimit, totalLimit } = input;
    const units = input.allowance?.units ?? 0;
    const windows = input.allowance?.windows ?? [];
    return this.uow.run(async () => {
      // Serialises every reservation of this user. The lock is released at COMMIT/ROLLBACK. The
      // counts below are read AFTER the lock is held (each statement of a READ COMMITTED
      // transaction gets a fresh snapshot), so no concurrent reservation can slip between the
      // read and the increment: neither a daily request limit nor an allowance window can be overspent.
      await this.db.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`ai_usage:${userId}`]);

      // Usage days are UTC days: the caller passes the day computed from its clock; the fallback is the
      // database's UTC day (not the session-time-zone date).
      const { rows } = await this.db.query<{ action_count: number; total_count: number; usage_date: string }>(
        `SELECT COALESCE(SUM(request_count) FILTER (WHERE action_type = $2), 0)::int AS action_count,
                COALESCE(SUM(request_count), 0)::int AS total_count,
                ${usageDaySql('$3')}::text AS usage_date
           FROM user_ai_usage
          WHERE user_id = $1 AND usage_date = ${usageDaySql('$3')}`,
        [userId, actionType, input.usageDate ?? null],
      );
      const current = rows[0]!;
      const snapshot = {
        usageDate: current.usage_date,
        actionCount: current.action_count,
        totalCount: current.total_count,
      };

      if (current.action_count >= actionLimit) return { allowed: false, reason: 'action_limit', ...snapshot };
      if (current.total_count >= totalLimit) return { allowed: false, reason: 'total_limit', ...snapshot };

      // Allowance windows (weekly and/or monthly), each the sum of charged units over its UTC days. One
      // statement for all windows; it range-scans the ledger's primary key (user_id, usage_date, action_type).
      let windowUsage: AiAllowanceWindowUsage[] = [];
      if (windows.length > 0) {
        const used = await this.db.query<{ ord: string; units_used: number }>(
          `SELECT w.ord, COALESCE(SUM(u.allowance_units), 0)::int AS units_used
             FROM unnest($2::date[], $3::date[]) WITH ORDINALITY AS w(period_start, period_end, ord)
             LEFT JOIN user_ai_usage u
               ON u.user_id = $1 AND u.usage_date >= w.period_start AND u.usage_date < w.period_end
            GROUP BY w.ord
            ORDER BY w.ord`,
          [userId, windows.map((w) => w.periodStart), windows.map((w) => w.periodEnd)],
        );
        windowUsage = windows.map((w, i) => ({
          period: w.period,
          periodStart: w.periodStart,
          periodEnd: w.periodEnd,
          unitLimit: w.unitLimit,
          unitsUsed: used.rows[i]?.units_used ?? 0,
        }));
        // A feature weighted 0 costs nothing, so no allowance refuses it.
        const exhausted = units > 0 ? windowUsage.find((w) => w.unitsUsed + units > w.unitLimit) : undefined;
        if (exhausted) return { allowed: false, reason: 'allowance_limit', ...snapshot, window: exhausted };
      }

      const updated = await this.db.query<{ request_count: number }>(
        `INSERT INTO user_ai_usage (user_id, usage_date, action_type, request_count, allowance_units, updated_at)
         VALUES ($1, $3::date, $2, 1, $4, NOW())
         ON CONFLICT (user_id, usage_date, action_type)
         DO UPDATE SET request_count = user_ai_usage.request_count + 1,
                       allowance_units = user_ai_usage.allowance_units + EXCLUDED.allowance_units,
                       updated_at = NOW()
         RETURNING request_count`,
        [userId, actionType, snapshot.usageDate, units],
      );
      return {
        allowed: true,
        usageDate: snapshot.usageDate,
        actionCount: updated.rows[0]!.request_count,
        totalCount: snapshot.totalCount + 1,
        unitsCharged: units,
        allowanceWindows: windowUsage.map((w) => ({ ...w, unitsUsed: w.unitsUsed + units })),
      };
    });
  }

  async releaseAiUsage(input: {
    userId: string;
    actionType: AiUsageActionType;
    usageDate: string;
    units?: number;
  }): Promise<void> {
    // A single atomic decrement needs no advisory lock: it can only lower a counter, so a
    // concurrent reservation that read the old value errs on the side of rejecting.
    await this.db.query(
      `UPDATE user_ai_usage
          SET request_count = GREATEST(request_count - 1, 0),
              allowance_units = GREATEST(allowance_units - $4, 0),
              updated_at = NOW()
        WHERE user_id = $1 AND usage_date = $2::date AND action_type = $3`,
      [input.userId, input.usageDate, input.actionType, input.units ?? 0],
    );
  }

  async refundAllowanceUnits(input: {
    userId: string;
    actionType: AiUsageActionType;
    usageDate: string;
    units: number;
  }): Promise<void> {
    // Same reasoning as releaseAiUsage: a lone decrement can only make a concurrent check stricter.
    await this.db.query(
      `UPDATE user_ai_usage
          SET allowance_units = GREATEST(allowance_units - $4, 0), updated_at = NOW()
        WHERE user_id = $1 AND usage_date = $2::date AND action_type = $3`,
      [input.userId, input.usageDate, input.actionType, input.units],
    );
  }

  // =========================================================================
  // GEMINI CONFIGURATION & MODEL MANAGEMENT
  // =========================================================================

  private mapGeminiConfigRow(row: GeminiConfigRow): GeminiConfigRecord {
    return {
      provider: row.provider,
      encryptedApiKey: row.encrypted_api_key ?? null,
      keyMask: row.key_mask ?? null,
      previousEncryptedApiKey: row.previous_encrypted_api_key ?? null,
      previousKeyMask: row.previous_key_mask ?? null,
      defaultModel: row.default_model || 'gemini-3.5-flash-lite',
      fallbackModel: row.fallback_model || 'gemini-3.1-flash-lite',
      coachModel: row.coach_model || row.default_model || 'gemini-3.5-flash-lite',
      mealPhotoModel: row.meal_photo_model || row.default_model || 'gemini-3.5-flash-lite',
      voiceMealModel: row.voice_meal_model || row.default_model || 'gemini-3.5-flash-lite',
      workoutGeneratorModel: row.workout_generator_model || row.default_model || 'gemini-3.5-flash-lite',
      version: row.version,
      updatedBy: row.updated_by ?? null,
      updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : String(row.updated_at),
    };
  }

  async getGeminiConfig(): Promise<GeminiConfigRecord> {
    const res = await this.db.query<GeminiConfigRow>(
      `SELECT provider, encrypted_api_key, key_mask, previous_encrypted_api_key, previous_key_mask,
              default_model, fallback_model, coach_model, meal_photo_model, voice_meal_model, workout_generator_model,
              version, updated_by, updated_at
       FROM gemini_config
       WHERE provider = 'google_gemini'`,
    );

    if (res.rows.length === 0) {
      const inserted = await this.db.query<GeminiConfigRow>(
        `INSERT INTO gemini_config (provider, default_model, fallback_model, coach_model, meal_photo_model, voice_meal_model, workout_generator_model, version)
         VALUES ('google_gemini', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-3.5-flash-lite', 'gemini-3.5-flash-lite', 'gemini-3.5-flash-lite', 'gemini-3.5-flash-lite', 1)
         ON CONFLICT (provider) DO UPDATE SET updated_at = NOW()
         RETURNING provider, encrypted_api_key, key_mask, previous_encrypted_api_key, previous_key_mask,
                   default_model, fallback_model, coach_model, meal_photo_model, voice_meal_model, workout_generator_model,
                   version, updated_by, updated_at`,
      );
      return this.mapGeminiConfigRow(inserted.rows[0]!);
    }

    return this.mapGeminiConfigRow(res.rows[0]!);
  }

  async updateGeminiConfig(
    updates: Partial<GeminiConfigRecord>,
    expectedVersion?: number,
    updatedBy?: string,
  ): Promise<GeminiConfigRecord> {
    const setClauses: string[] = ['updated_at = NOW()', 'version = version + 1'];
    const values: unknown[] = [];
    let idx = 1;

    if (updates.encryptedApiKey !== undefined) {
      setClauses.push(`encrypted_api_key = $${idx++}`);
      values.push(updates.encryptedApiKey);
    }
    if (updates.keyMask !== undefined) {
      setClauses.push(`key_mask = $${idx++}`);
      values.push(updates.keyMask);
    }
    if (updates.previousEncryptedApiKey !== undefined) {
      setClauses.push(`previous_encrypted_api_key = $${idx++}`);
      values.push(updates.previousEncryptedApiKey);
    }
    if (updates.previousKeyMask !== undefined) {
      setClauses.push(`previous_key_mask = $${idx++}`);
      values.push(updates.previousKeyMask);
    }
    if (updates.defaultModel !== undefined) {
      setClauses.push(`default_model = $${idx++}`);
      values.push(updates.defaultModel);
    }
    if (updates.fallbackModel !== undefined) {
      setClauses.push(`fallback_model = $${idx++}`);
      values.push(updates.fallbackModel);
    }
    if (updates.coachModel !== undefined) {
      setClauses.push(`coach_model = $${idx++}`);
      values.push(updates.coachModel);
    }
    if (updates.mealPhotoModel !== undefined) {
      setClauses.push(`meal_photo_model = $${idx++}`);
      values.push(updates.mealPhotoModel);
    }
    if (updates.voiceMealModel !== undefined) {
      setClauses.push(`voice_meal_model = $${idx++}`);
      values.push(updates.voiceMealModel);
    }
    if (updates.workoutGeneratorModel !== undefined) {
      setClauses.push(`workout_generator_model = $${idx++}`);
      values.push(updates.workoutGeneratorModel);
    }
    if (updatedBy !== undefined) {
      setClauses.push(`updated_by = $${idx++}`);
      values.push(updatedBy);
    }

    let whereClause = `WHERE provider = 'google_gemini'`;
    if (expectedVersion !== undefined) {
      whereClause += ` AND version = $${idx}`;
      values.push(expectedVersion);
    }

    const query = `
      UPDATE gemini_config
      SET ${setClauses.join(', ')}
      ${whereClause}
      RETURNING provider, encrypted_api_key, key_mask, previous_encrypted_api_key, previous_key_mask,
                default_model, fallback_model, coach_model, meal_photo_model, voice_meal_model, workout_generator_model,
                version, updated_by, updated_at
    `;

    const res = await this.db.query<GeminiConfigRow>(query, values);
    if (res.rows.length === 0) {
      throw new AppError(
        'conflict',
        'VERSION_CONFLICT',
        'Gemini configuration was modified by another administrator. Please refresh and try again.',
      );
    }

    return this.mapGeminiConfigRow(res.rows[0]!);
  }

  async rollbackGeminiApiKey(expectedVersion?: number, updatedBy?: string): Promise<GeminiConfigRecord> {
    const current = await this.getGeminiConfig();
    if (!current.previousEncryptedApiKey) {
      throw new AppError(
        'bad_request',
        'BAD_REQUEST',
        'No previous Gemini API key is available for rollback.',
      );
    }

    return this.updateGeminiConfig(
      {
        encryptedApiKey: current.previousEncryptedApiKey,
        keyMask: current.previousKeyMask,
        previousEncryptedApiKey: current.encryptedApiKey,
        previousKeyMask: current.keyMask,
      },
      expectedVersion,
      updatedBy,
    );
  }

  async getGeminiModelsWithPricing(): Promise<GeminiModelInfo[]> {
    const res = await this.db.query<{
      model: string;
      input_price_per_million: string | number;
      output_price_per_million: string | number;
      cached_input_price_per_million: string | number;
    }>(
      `SELECT model, input_price_per_million, output_price_per_million, cached_input_price_per_million
       FROM gemini_pricing
       ORDER BY model ASC`,
    );

    const modelDisplayNames: Record<string, string> = {
      'gemini-3.5-flash': 'Gemini 3.5 Flash (Fast, Multimodal, Recommended)',
      'gemini-3.5-flash-lite': 'Gemini 3.5 Flash Lite (Lightweight, High-Volume, Preferred Primary)',
      'gemini-3.1-flash-lite': 'Gemini 3.1 Flash Lite (Fast Fallback, Multimodal)',
      'gemini-2.5-flash': 'Gemini 2.5 Flash (Fast, Multimodal)',
      'gemini-2.5-flash-lite': 'Gemini 2.5 Flash Lite (Lightweight, High-Volume)',
      'gemini-2.5-pro': 'Gemini 2.5 Pro (Deep Reasoning & Analysis)',
      'gemini-2.0-flash': 'Gemini 2.0 Flash (Stable Multimodal)',
      'gemini-1.5-flash': 'Gemini 1.5 Flash (Legacy Fast)',
      'gemini-1.5-pro': 'Gemini 1.5 Pro (Legacy High-Capacity)',
    };

    return res.rows.map((r) => {
      const isLite = r.model.includes('lite');
      return {
        model: r.model,
        displayName: modelDisplayNames[r.model] || r.model,
        capabilities: {
          text: true,
          vision: !isLite || r.model.includes('flash'),
          audio: r.model.includes('flash'),
        },
        inputPricePerMillion: Number(r.input_price_per_million),
        outputPricePerMillion: Number(r.output_price_per_million),
        cachedInputPricePerMillion: Number(r.cached_input_price_per_million),
        isDefault: r.model === 'gemini-3.5-flash' || r.model === 'gemini-2.5-flash',
      };
    });
  }

  // =========================================================================
  // GEMINI USAGE TELEMETRY & ANALYTICS
  // =========================================================================

  async recordGeminiUsage(event: Omit<GeminiUsageEvent, 'id' | 'createdAt'>): Promise<void> {
    await this.db.query(
      `INSERT INTO gemini_usage_events (
        request_id, user_id, feature, model, status,
        input_tokens, output_tokens, cached_tokens, total_tokens,
        estimated_cost_usd, duration_ms, error_category, provider_request_id, created_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, NOW())`,
      [
        event.requestId,
        event.userId ?? null,
        event.feature,
        event.model,
        event.status,
        event.inputTokens,
        event.outputTokens,
        event.cachedTokens,
        event.totalTokens,
        event.estimatedCostUsd,
        event.durationMs,
        event.errorCategory ?? null,
        event.providerRequestId ?? null,
      ],
    );
  }

  async getGeminiUsageEvents(filters: {
    feature?: string;
    model?: string;
    status?: string;
    from?: string;
    to?: string;
    limit: number;
    offset: number;
  }): Promise<{ items: GeminiUsageEvent[]; total: number }> {
    const conditions: string[] = ['1=1'];
    const values: unknown[] = [];

    if (filters.feature) {
      values.push(filters.feature);
      conditions.push(`feature = $${values.length}`);
    }
    if (filters.model) {
      values.push(filters.model);
      conditions.push(`model = $${values.length}`);
    }
    if (filters.status) {
      values.push(filters.status);
      conditions.push(`status = $${values.length}`);
    }
    if (filters.from) {
      values.push(new Date(filters.from));
      conditions.push(`created_at >= $${values.length}`);
    }
    if (filters.to) {
      values.push(new Date(filters.to));
      conditions.push(`created_at <= $${values.length}`);
    }

    const where = conditions.join(' AND ');

    const countRes = await this.db.query<{ total: string }>(
      `SELECT COUNT(*)::text as total FROM gemini_usage_events WHERE ${where}`,
      values,
    );
    const total = parseInt(countRes.rows[0]?.total ?? '0', 10);

    const limitParam = values.length + 1;
    const offsetParam = values.length + 2;
    const itemsQuery = `
      SELECT id, request_id, user_id, feature, model, status,
             input_tokens, output_tokens, cached_tokens, total_tokens,
             estimated_cost_usd, duration_ms, error_category, provider_request_id, created_at
      FROM gemini_usage_events
      WHERE ${where}
      ORDER BY created_at DESC
      LIMIT $${limitParam} OFFSET $${offsetParam}
    `;

    const itemsRes = await this.db.query<GeminiUsageEventRow>(itemsQuery, [
      ...values,
      filters.limit,
      filters.offset,
    ]);

    const items: GeminiUsageEvent[] = itemsRes.rows.map((r) => ({
      id: r.id,
      requestId: r.request_id,
      userId: r.user_id,
      feature: r.feature,
      model: r.model,
      status: r.status,
      inputTokens: r.input_tokens,
      outputTokens: r.output_tokens,
      cachedTokens: r.cached_tokens,
      totalTokens: r.total_tokens,
      estimatedCostUsd: Number(r.estimated_cost_usd),
      durationMs: r.duration_ms,
      errorCategory: r.error_category,
      providerRequestId: r.provider_request_id,
      createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
    }));

    return { items, total };
  }

  async getGeminiUsageSummary(): Promise<GeminiUsageSummary> {
    const res = await this.db.query<{
      today_requests: string;
      monthly_requests: string;
      total_tokens: string;
      input_tokens: string;
      output_tokens: string;
      cached_tokens: string;
      estimated_monthly_cost_usd: string;
      failed_requests: string;
      avg_duration_ms: string;
      fallback_count: string;
      rate_limited_count: string;
    }>(
      `SELECT
         COUNT(CASE WHEN created_at >= (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::DATE THEN 1 END)::text AS today_requests,
         COUNT(CASE WHEN created_at >= date_trunc('month', CURRENT_TIMESTAMP AT TIME ZONE 'UTC') THEN 1 END)::text AS monthly_requests,
         COALESCE(SUM(total_tokens), 0)::text AS total_tokens,
         COALESCE(SUM(input_tokens), 0)::text AS input_tokens,
         COALESCE(SUM(output_tokens), 0)::text AS output_tokens,
         COALESCE(SUM(cached_tokens), 0)::text AS cached_tokens,
         COALESCE(SUM(CASE WHEN created_at >= date_trunc('month', CURRENT_TIMESTAMP AT TIME ZONE 'UTC') THEN estimated_cost_usd ELSE 0 END), 0)::text AS estimated_monthly_cost_usd,
         COUNT(CASE WHEN status != 'success' THEN 1 END)::text AS failed_requests,
         COALESCE(ROUND(AVG(duration_ms)), 0)::text AS avg_duration_ms,
         COUNT(CASE WHEN error_category = 'FALLBACK_SUCCESS' THEN 1 END)::text AS fallback_count,
         COUNT(CASE WHEN status = 'rate_limited' THEN 1 END)::text AS rate_limited_count
       FROM gemini_usage_events`,
    );

    const row = res.rows[0];
    return {
      todayRequests: parseInt(row?.today_requests ?? '0', 10),
      monthlyRequests: parseInt(row?.monthly_requests ?? '0', 10),
      totalTokens: parseInt(row?.total_tokens ?? '0', 10),
      inputTokens: parseInt(row?.input_tokens ?? '0', 10),
      outputTokens: parseInt(row?.output_tokens ?? '0', 10),
      cachedTokens: parseInt(row?.cached_tokens ?? '0', 10),
      estimatedMonthlyCostUsd: Number(row?.estimated_monthly_cost_usd ?? 0),
      failedRequests: parseInt(row?.failed_requests ?? '0', 10),
      avgDurationMs: parseInt(row?.avg_duration_ms ?? '0', 10),
      fallbackCount: parseInt(row?.fallback_count ?? '0', 10),
      rateLimitedCount: parseInt(row?.rate_limited_count ?? '0', 10),
    };
  }

  async getGeminiUsageByFeature(from?: string, to?: string): Promise<GeminiFeatureUsage[]> {
    const conditions: string[] = ['1=1'];
    const values: unknown[] = [];

    if (from) {
      values.push(new Date(from));
      conditions.push(`created_at >= $${values.length}`);
    }
    if (to) {
      values.push(new Date(to));
      conditions.push(`created_at <= $${values.length}`);
    }

    const res = await this.db.query<{
      feature: string;
      request_count: string;
      total_tokens: string;
      estimated_cost_usd: string;
    }>(
      `SELECT
         feature,
         COUNT(*)::text AS request_count,
         COALESCE(SUM(total_tokens), 0)::text AS total_tokens,
         COALESCE(SUM(estimated_cost_usd), 0)::text AS estimated_cost_usd
       FROM gemini_usage_events
       WHERE ${conditions.join(' AND ')}
       GROUP BY feature
       ORDER BY COUNT(*) DESC`,
      values,
    );

    return res.rows.map((r) => ({
      feature: r.feature,
      requestCount: parseInt(r.request_count, 10),
      totalTokens: parseInt(r.total_tokens, 10),
      estimatedCostUsd: Number(r.estimated_cost_usd),
    }));
  }

  async getGeminiUsageByModel(from?: string, to?: string): Promise<GeminiModelUsage[]> {
    const conditions: string[] = ['1=1'];
    const values: unknown[] = [];

    if (from) {
      values.push(new Date(from));
      conditions.push(`created_at >= $${values.length}`);
    }
    if (to) {
      values.push(new Date(to));
      conditions.push(`created_at <= $${values.length}`);
    }

    const res = await this.db.query<{
      model: string;
      request_count: string;
      total_tokens: string;
      estimated_cost_usd: string;
    }>(
      `SELECT
         model,
         COUNT(*)::text AS request_count,
         COALESCE(SUM(total_tokens), 0)::text AS total_tokens,
         COALESCE(SUM(estimated_cost_usd), 0)::text AS estimated_cost_usd
       FROM gemini_usage_events
       WHERE ${conditions.join(' AND ')}
       GROUP BY model
       ORDER BY COUNT(*) DESC`,
      values,
    );

    return res.rows.map((r) => ({
      model: r.model,
      requestCount: parseInt(r.request_count, 10),
      totalTokens: parseInt(r.total_tokens, 10),
      estimatedCostUsd: Number(r.estimated_cost_usd),
    }));
  }

  async getGeminiDailyTrends(days = 14): Promise<GeminiDailyTrendItem[]> {
    const res = await this.db.query<{
      day: Date;
      request_count: string;
      total_tokens: string;
      estimated_cost_usd: string;
    }>(
      `SELECT
         date_trunc('day', created_at) AS day,
         COUNT(*)::text AS request_count,
         COALESCE(SUM(total_tokens), 0)::text AS total_tokens,
         COALESCE(SUM(estimated_cost_usd), 0)::text AS estimated_cost_usd
       FROM gemini_usage_events
       WHERE created_at >= NOW() - ($1 || ' days')::interval
       GROUP BY date_trunc('day', created_at)
       ORDER BY day ASC`,
      [days],
    );

    return res.rows.map((r) => ({
      date: (r.day instanceof Date ? r.day : new Date(r.day)).toISOString().split('T')[0]!,
      requestCount: parseInt(r.request_count, 10),
      totalTokens: parseInt(r.total_tokens, 10),
      estimatedCostUsd: Number(r.estimated_cost_usd),
    }));
  }
}
