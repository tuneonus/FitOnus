export interface MaintenanceSettingValue {
  enabled: boolean;
  message: string;
  expectedEndTime: string | null;
}

export interface MinVersionSettingValue {
  androidMinVersion: string;
}

export interface ForceUpdateSettingValue {
  enabled: boolean;
  updateMessage: string;
  storeUrl: string;
}

export interface SupportSettingValue {
  email: string;
  website: string;
  contactInfo: string;
}

export interface LegalSettingValue {
  privacyPolicyUrl: string;
  termsOfServiceUrl: string;
}

export interface FeatureFlagsSettingValue {
  aiCoach: boolean;
  mealPhotoScanner: boolean;
  voiceMealEntry: boolean;
  workoutGenerator: boolean;
}

export interface AiLimitsSettingValue {
  dailyGlobalLimit: number;
  coachChatDailyLimit: number;
  mealPhotoDailyLimit: number;
  voiceMealDailyLimit: number;
  workoutGeneratorDailyLimit: number;
}

export type AppSettingKey =
  | 'app.maintenance'
  | 'app.min_version'
  | 'app.force_update'
  | 'app.support'
  | 'app.legal'
  | 'features.flags'
  | 'ai.limits';

export interface AppSettingValueMap {
  'app.maintenance': MaintenanceSettingValue;
  'app.min_version': MinVersionSettingValue;
  'app.force_update': ForceUpdateSettingValue;
  'app.support': SupportSettingValue;
  'app.legal': LegalSettingValue;
  'features.flags': FeatureFlagsSettingValue;
  'ai.limits': AiLimitsSettingValue;
}

export interface AppSettingRecord<K extends AppSettingKey = AppSettingKey> {
  key: K;
  category: string;
  value: AppSettingValueMap[K];
  description: string | null;
  updatedBy: string | null;
  updatedAt: string;
  version: number;
}

export interface PublicAppConfig {
  maintenance: MaintenanceSettingValue;
  minVersion: MinVersionSettingValue;
  forceUpdate: ForceUpdateSettingValue;
  support: SupportSettingValue;
  legal: LegalSettingValue;
  features: FeatureFlagsSettingValue;
  aiLimits: AiLimitsSettingValue;
}

export type AiUsageActionType = 'coach_chat' | 'meal_photo' | 'voice_meal' | 'workout_generator';

export type AiAllowancePeriod = 'daily' | 'weekly' | 'monthly';

/** One subscription allowance window to enforce, in weighted units, over UTC days [periodStart, periodEnd). */
export interface AiAllowanceWindowLimit {
  period: AiAllowancePeriod;
  /** First UTC day of the window (YYYY-MM-DD). */
  periodStart: string;
  /** First UTC day after the window (YYYY-MM-DD): the reset. */
  periodEnd: string;
  unitLimit: number;
}

export interface AiUsageReserveInput {
  userId: string;
  actionType: AiUsageActionType;
  /** Maximum requests for this action per user per day. */
  actionLimit: number;
  /** Maximum requests across all AI actions per user per day (`ai.limits.dailyGlobalLimit`). */
  totalLimit: number;
  /** UTC day to charge (YYYY-MM-DD); the database's current UTC day when omitted. */
  usageDate?: string;
  /** Subscription allowance to enforce and charge; omitted means daily limits only. */
  allowance?: { units: number; windows: readonly AiAllowanceWindowLimit[] };
}

/** Units used in one allowance window: post-charge when admitted, current when rejected. */
export interface AiAllowanceWindowUsage {
  period: AiAllowancePeriod;
  periodStart: string;
  periodEnd: string;
  unitLimit: number;
  unitsUsed: number;
}

/** Counts are post-increment when `allowed`, and the unchanged current counts when rejected. */
export type AiUsageReserveResult =
  | {
      allowed: true;
      usageDate: string;
      actionCount: number;
      totalCount: number;
      /** Allowance units charged with this request (0 when no allowance applies). */
      unitsCharged?: number;
      allowanceWindows?: AiAllowanceWindowUsage[];
    }
  | {
      allowed: false;
      reason: 'action_limit' | 'total_limit';
      usageDate: string;
      actionCount: number;
      totalCount: number;
    }
  | {
      allowed: false;
      reason: 'allowance_limit';
      usageDate: string;
      actionCount: number;
      totalCount: number;
      /** The first window the request does not fit in. */
      window: AiAllowanceWindowUsage;
    };

export interface AiUsageStats {
  todayTotalRequests: number;
  todayActiveAiUsers: number;
  breakdownByAction: Record<AiUsageActionType, number>;
}
