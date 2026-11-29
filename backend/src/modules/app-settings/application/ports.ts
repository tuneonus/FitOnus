import type {
  AiAllowancePeriod,
  AiAllowanceWindowLimit,
  AiAllowanceWindowUsage,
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

export interface AppSettingsRepository {
  getAllSettings(): Promise<AppSettingRecord[]>;
  getSettingByKey<K extends AppSettingKey>(key: K): Promise<AppSettingRecord<K> | null>;
  updateSetting<K extends AppSettingKey>(
    key: K,
    value: AppSettingValueMap[K],
    expectedVersion?: number,
    updatedBy?: string,
  ): Promise<AppSettingRecord<K>>;
  getPublicConfig(): Promise<PublicAppConfig>;
  getTodayAiUsageStats(): Promise<AiUsageStats>;
  getUserTodayAiUsage(userId: string, actionType: AiUsageActionType): Promise<number>;
  /**
   * Atomically checks both daily request limits and every allowance window and, only when all admit the request,
   * adds one request and the allowance units. Concurrent calls for the same user are serialised, so no limit can
   * be exceeded by parallel requests. Never implement this as a separate read followed by a write.
   */
  reserveAiUsage(input: AiUsageReserveInput): Promise<AiUsageReserveResult>;
  /**
   * Returns one previously reserved request and its allowance units (never below zero) for the day it was
   * reserved on.
   */
  releaseAiUsage(input: {
    userId: string;
    actionType: AiUsageActionType;
    usageDate: string;
    units?: number;
  }): Promise<void>;
  /** Returns allowance units only (a semantic-cache hit keeps its request charge). Never below zero. */
  refundAllowanceUnits(input: {
    userId: string;
    actionType: AiUsageActionType;
    usageDate: string;
    units: number;
  }): Promise<void>;

  // Gemini Configuration & Model Management
  getGeminiConfig(): Promise<GeminiConfigRecord>;
  updateGeminiConfig(
    updates: Partial<GeminiConfigRecord>,
    expectedVersion?: number,
    updatedBy?: string,
  ): Promise<GeminiConfigRecord>;
  rollbackGeminiApiKey(expectedVersion?: number, updatedBy?: string): Promise<GeminiConfigRecord>;
  getGeminiModelsWithPricing(): Promise<GeminiModelInfo[]>;

  // Gemini Usage Telemetry & Analytics
  recordGeminiUsage(event: Omit<GeminiUsageEvent, 'id' | 'createdAt'>): Promise<void>;
  getGeminiUsageEvents(filters: {
    feature?: string;
    model?: string;
    status?: string;
    from?: string;
    to?: string;
    limit: number;
    offset: number;
  }): Promise<{ items: GeminiUsageEvent[]; total: number }>;
  getGeminiUsageSummary(): Promise<GeminiUsageSummary>;
  getGeminiUsageByFeature(from?: string, to?: string): Promise<GeminiFeatureUsage[]>;
  getGeminiUsageByModel(from?: string, to?: string): Promise<GeminiModelUsage[]>;
  getGeminiDailyTrends(days?: number): Promise<GeminiDailyTrendItem[]>;
}

export interface AdminAuditLoggerPort {
  recordAuditLog(entry: {
    adminId: string;
    action:
      | 'admin.settings_update'
      | 'admin.gemini_config_update'
      | 'admin.gemini_key_update'
      | 'admin.gemini_key_rollback';
    targetUserId?: string | null;
    details?: Record<string, unknown>;
    ipAddress?: string | null;
    userAgent?: string | null;
  }): Promise<unknown>;
}

/** An allowance window plus the warning thresholds (percent) that apply to it. */
export interface AiAllowanceWindowQuote extends AiAllowanceWindowLimit {
  warningThresholds: readonly number[];
}

/** What one AI request costs a member and which subscription allowance windows apply right now. */
export interface AiAllowanceQuote {
  planCode: string;
  /** Allowance units per request for this feature (its active weight). */
  unitWeight: number;
  /** Empty when the member's plan has no allowance policy: only the daily limits apply. */
  windows: readonly AiAllowanceWindowQuote[];
}

export interface AiAllowanceThresholdCrossing {
  period: AiAllowancePeriod;
  periodStart: string;
  threshold: number;
}

/**
 * Subscription allowances, provided by the subscriptions module (wired in the composition root). The quota owns
 * the usage ledger; the subscriptions module owns plans, policies, weights and adjustments.
 */
export interface AiAllowanceProvider {
  quote(userId: string, action: AiUsageActionType, now: Date): Promise<AiAllowanceQuote>;
  /**
   * Records threshold crossings once per member, plan, period and threshold (`planCode` is the quote's plan, whose
   * limit was crossed); returns the newly recorded ones.
   */
  recordThresholdCrossings(
    userId: string,
    crossings: readonly AiAllowanceThresholdCrossing[],
    planCode: string,
  ): Promise<AiAllowanceThresholdCrossing[]>;
}

export type { AiAllowanceWindowUsage };
