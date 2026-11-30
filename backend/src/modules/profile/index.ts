import type { SqlExecutor } from '../../database/transaction.js';
import type { UnitOfWork } from '../../shared/application/unit-of-work.js';
import type { RouteGroup } from '../../shared/http/route.js';
import type { ImageLogger } from '../../shared/images/public-image-check.js';
import type { PrivateMedia } from '../../shared/private-media/index.js';
import { BRAND } from '../../config/brand.js';
import { CompleteOnboardingUseCase } from './application/use-cases/complete-onboarding.js';
import { GetConsentStatusUseCase, RecordConsentUseCase } from './application/use-cases/consents.js';
import { GetUserProfileUseCase } from './application/use-cases/get-profile.js';
import { GetUserSettingsUseCase } from './application/use-cases/get-settings.js';
import { SaveOnboardingStepUseCase } from './application/use-cases/save-onboarding-step.js';
import { UpdateUserProfileUseCase } from './application/use-cases/update-profile.js';
import { UpdateUserSettingsUseCase } from './application/use-cases/update-settings.js';
import { GetAvatarUseCase } from './application/use-cases/get-avatar.js';
import { RemoveAvatarUseCase } from './application/use-cases/remove-avatar.js';
import { UploadAvatarUseCase } from './application/use-cases/upload-avatar.js';
import { PgAvatarRepository } from './infrastructure/pg-avatar-repository.js';
import { PgConsentRepository } from './infrastructure/pg-consent-repository.js';
import type { LegalVersions } from './domain/consent.js';
import { PgProfileRepository } from './infrastructure/pg-profile-repository.js';
import { PgSettingsRepository } from './infrastructure/pg-settings-repository.js';
import { createAvatarController } from './interface/avatar.controller.js';
import { createAvatarRoutes, type AvatarRouteLimiters } from './interface/avatar.routes.js';
import { createProfileController } from './interface/profile.controller.js';
import { createProfileRoutes } from './interface/profile.routes.js';

export type {
  DietType,
  ExperienceLevel,
  FitnessGoal,
  OnboardingStep,
  Sex,
  WorkoutPlace,
} from './domain/fitness-profile.js';
export type { ThemeMode, UnitSystem } from './domain/user-settings.js';
// The single resolver of a member's daily calorie, macro and water targets (read by nutrition and the dashboard).
export {
  ageFromDateOfBirth,
  DEFAULT_DAILY_TARGETS,
  personalFoodTargets,
  resolveDailyTargets,
} from './domain/daily-targets.js';
export type { DailyTargetsInput, DailyTargetsSource, ResolvedDailyTargets } from './domain/daily-targets.js';
export type {
  OnboardingCompleteView,
  UserProfileView,
  UserSettingsView,
} from './application/profile-view.js';

export type { ProfileWithIdentity } from './application/ports.js';
// Versioned member consents: the composition root shares one store with the auth module's registration.
export { PgConsentRepository } from './infrastructure/pg-consent-repository.js';
export type { LegalVersions } from './domain/consent.js';

/** The legal text versions in force, from brand/brand.json. */
export const CURRENT_LEGAL_VERSIONS: LegalVersions = {
  terms: BRAND.legal.termsVersion,
  healthData: BRAND.legal.healthDataConsentVersion,
};
export type { AvatarResponse, AvatarView } from './application/avatar-view.js';

export interface ProfileModule {
  routes: RouteGroup;
  profileRepo: PgProfileRepository;
}

export function createProfileModule(deps: {
  basePath: string;
  db: SqlExecutor;
  uow: UnitOfWork;
  /** Minimum member age in whole years (MEMBER_MIN_AGE), checked on every stored date of birth. */
  minimumAge: number;
  /** Defaults to a store on `db`. */
  consents?: PgConsentRepository;
  /** Defaults to CURRENT_LEGAL_VERSIONS. */
  legalVersions?: LegalVersions;
  /** The private member-photo storage. Null/omitted when it is not configured: avatar upload then answers 503. */
  privateMedia?: PrivateMedia | null;
  /** The upload budget for avatars. Omitted in tests that do not exercise rate limiting. */
  limiters?: AvatarRouteLimiters;
  logger?: ImageLogger;
}): ProfileModule {
  const profileRepo = new PgProfileRepository(deps.db);
  const settingsRepo = new PgSettingsRepository(deps.db);
  const consents = deps.consents ?? new PgConsentRepository(deps.db);
  const versions = deps.legalVersions ?? CURRENT_LEGAL_VERSIONS;
  const { minimumAge } = deps;

  const controller = createProfileController({
    getProfile: new GetUserProfileUseCase({ profileRepo }),
    updateProfile: new UpdateUserProfileUseCase({ profileRepo, minimumAge }),
    saveOnboardingStep: new SaveOnboardingStepUseCase({ profileRepo, consents, versions, minimumAge }),
    completeOnboarding: new CompleteOnboardingUseCase({ profileRepo, minimumAge }),
    getSettings: new GetUserSettingsUseCase({ settingsRepo }),
    updateSettings: new UpdateUserSettingsUseCase({ settingsRepo, consents, versions }),
    getConsents: new GetConsentStatusUseCase({ consents, versions }),
    recordConsent: new RecordConsentUseCase({ consents, settingsRepo, versions, uow: deps.uow }),
  });

  const avatars = new PgAvatarRepository(deps.db);
  const media = deps.privateMedia ?? null;
  const avatarController = createAvatarController({
    getAvatar: new GetAvatarUseCase({ avatars, media, logger: deps.logger }),
    uploadAvatar: new UploadAvatarUseCase({ avatars, media, logger: deps.logger }),
    removeAvatar: new RemoveAvatarUseCase({ avatars, media }),
  });

  const profileRoutes = createProfileRoutes(deps.basePath, controller);
  return {
    routes: {
      basePath: profileRoutes.basePath,
      routes: [...profileRoutes.routes, ...createAvatarRoutes(avatarController, deps.limiters)],
    },
    profileRepo,
  };
}
