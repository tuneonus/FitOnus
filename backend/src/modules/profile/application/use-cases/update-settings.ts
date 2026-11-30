import type { Actor } from '../../../../shared/auth/actor.js';
import type { LegalVersions } from '../../domain/consent.js';
import { assertHealthDataConsent } from '../health-consent.js';
import type { ConsentRepository, SettingsRepository, UpdateSettingsParams } from '../ports.js';
import { toSettingsView, type UserSettingsView } from '../profile-view.js';

export class UpdateUserSettingsUseCase {
  constructor(
    private readonly deps: {
      settingsRepo: SettingsRepository;
      consents: ConsentRepository;
      versions: LegalVersions;
    },
  ) {}

  async execute(actor: Actor, patch: UpdateSettingsParams): Promise<UserSettingsView> {
    // Turning health or wearable syncing on needs health-data consent; turning either off never does.
    if (patch.healthConnectEnabled === true || patch.smartwatchConnected === true) {
      await assertHealthDataConsent(this.deps.consents, this.deps.versions, actor.userId);
    }
    await this.deps.settingsRepo.ensureSettings(actor.userId);
    const updated = await this.deps.settingsRepo.updateSettings(actor.userId, patch);
    return toSettingsView(updated);
  }
}
