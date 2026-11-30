import { AppError } from '../../../shared/errors/app-error.js';
import { toConsentStatus, type LegalVersions } from '../domain/consent.js';
import type { ConsentRepository } from './ports.js';

/**
 * Health-platform reading (Health Connect / Apple Health) and wearable syncing may only be switched on while the
 * member's latest health-data decision is a grant of the current consent text. Independent of the Terms and of AI
 * Coach memory consent.
 */
export async function assertHealthDataConsent(
  consents: ConsentRepository,
  versions: LegalVersions,
  userId: string,
): Promise<void> {
  const status = toConsentStatus(await consents.latest(userId), versions);
  if (status.healthData.granted) return;
  throw new AppError(
    'forbidden',
    'HEALTH_CONSENT_REQUIRED',
    'Allow FitOnus to use your health data before connecting a health app or device.',
    { currentVersion: versions.healthData },
  );
}
