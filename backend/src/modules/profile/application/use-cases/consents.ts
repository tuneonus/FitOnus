import type { Actor } from '../../../../shared/auth/actor.js';
import type { UnitOfWork } from '../../../../shared/application/unit-of-work.js';
import { AppError } from '../../../../shared/errors/app-error.js';
import { toConsentStatus, type ConsentStatus, type LegalVersions } from '../../domain/consent.js';
import type { ConsentRepository, SettingsRepository } from '../ports.js';

export type RecordConsentInput =
  | { type: 'terms'; version: string }
  | { type: 'health_data'; version: string; granted: boolean };

export class GetConsentStatusUseCase {
  constructor(private readonly deps: { consents: ConsentRepository; versions: LegalVersions }) {}

  async execute(actor: Actor): Promise<ConsentStatus> {
    return toConsentStatus(await this.deps.consents.latest(actor.userId), this.deps.versions);
  }
}

/**
 * Records a member's decision on the version of a legal text that is in force. A Terms record is always an
 * acceptance (members who signed up before versioned acceptance existed, or after a new Terms version, accept here).
 * Withdrawing health-data consent also switches health and wearable syncing off in the same transaction.
 */
export class RecordConsentUseCase {
  constructor(
    private readonly deps: {
      consents: ConsentRepository;
      settingsRepo: SettingsRepository;
      versions: LegalVersions;
      uow: UnitOfWork;
    },
  ) {}

  async execute(actor: Actor, input: RecordConsentInput): Promise<ConsentStatus> {
    const current = input.type === 'terms' ? this.deps.versions.terms : this.deps.versions.healthData;
    if (input.version !== current) {
      throw new AppError(
        'conflict',
        'CONSENT_VERSION_MISMATCH',
        'This text has been updated. Review the latest version and try again.',
        { type: input.type, currentVersion: current },
      );
    }
    const granted = input.type === 'terms' ? true : input.granted;

    await this.deps.uow.run(async () => {
      await this.deps.consents.record(actor.userId, {
        type: input.type,
        version: input.version,
        granted,
        source: 'app',
      });
      if (input.type === 'health_data' && !granted) {
        await this.deps.settingsRepo.ensureSettings(actor.userId);
        await this.deps.settingsRepo.updateSettings(actor.userId, {
          healthConnectEnabled: false,
          smartwatchConnected: false,
        });
      }
    });
    return toConsentStatus(await this.deps.consents.latest(actor.userId), this.deps.versions);
  }
}
