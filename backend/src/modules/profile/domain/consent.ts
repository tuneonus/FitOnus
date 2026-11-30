/**
 * Versioned member consents (member_consents, migration 0044). Each type is independent: accepting the Terms never
 * implies health-data consent, and neither touches AI Coach memory consent (privacy_coach_sharing / coach_memories).
 */
export const CONSENT_TYPES = ['terms', 'health_data'] as const;
export type ConsentType = (typeof CONSENT_TYPES)[number];

export const CONSENT_SOURCES = ['signup', 'app'] as const;
export type ConsentSource = (typeof CONSENT_SOURCES)[number];

/** The legal text versions currently in force (brand/brand.json `legal.*`). */
export interface LegalVersions {
  terms: string;
  healthData: string;
}

export interface ConsentRecord {
  type: ConsentType;
  version: string;
  granted: boolean;
  recordedAt: Date;
}

export interface ConsentStatus {
  terms: {
    currentVersion: string;
    acceptedVersion: string | null;
    acceptedAt: Date | null;
    /** True only when the latest acceptance is of the version in force. */
    upToDate: boolean;
  };
  healthData: {
    currentVersion: string;
    version: string | null;
    recordedAt: Date | null;
    /** True only when the latest health-data decision is a grant of the version in force. */
    granted: boolean;
  };
}

export function toConsentStatus(
  latest: { terms: ConsentRecord | null; healthData: ConsentRecord | null },
  versions: LegalVersions,
): ConsentStatus {
  const { terms, healthData } = latest;
  return {
    terms: {
      currentVersion: versions.terms,
      acceptedVersion: terms?.version ?? null,
      acceptedAt: terms?.recordedAt ?? null,
      upToDate: terms !== null && terms.granted && terms.version === versions.terms,
    },
    healthData: {
      currentVersion: versions.healthData,
      version: healthData?.version ?? null,
      recordedAt: healthData?.recordedAt ?? null,
      granted: healthData !== null && healthData.granted && healthData.version === versions.healthData,
    },
  };
}
