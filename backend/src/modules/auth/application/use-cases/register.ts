import type { UnitOfWork } from '../../../../shared/application/unit-of-work.js';
import { AppError } from '../../../../shared/errors/app-error.js';
import type { PasswordHasher } from '../../../../shared/security/password-hasher.js';
import { assertPasswordPolicy } from '../../../../shared/security/password-policy.js';
import type { AuthTokens, ClientMeta, TermsAcceptancePort, UserAccountsPort } from '../ports.js';
import type { SessionIssuer } from '../session-issuer.js';

/**
 * Self-service registration. Disabled unless AUTH_PUBLIC_REGISTRATION=true; new accounts
 * always get the least-privileged role. The account, its Terms acceptance and the session are
 * created atomically, and only for the Terms version currently in force.
 */
export class RegisterUseCase {
  constructor(
    private readonly deps: {
      accounts: UserAccountsPort;
      passwordHasher: PasswordHasher;
      issuer: SessionIssuer;
      uow: UnitOfWork;
      publicRegistrationEnabled: boolean;
      terms: { currentVersion: string; acceptances: TermsAcceptancePort };
    },
  ) {}

  async execute(
    input: { email: string; displayName: string; password: string; acceptedTermsVersion: string },
    meta: ClientMeta,
  ): Promise<AuthTokens> {
    if (!this.deps.publicRegistrationEnabled) {
      throw new AppError('forbidden', 'REGISTRATION_DISABLED', 'Self-service registration is disabled.');
    }
    if (input.acceptedTermsVersion !== this.deps.terms.currentVersion) {
      throw new AppError(
        'conflict',
        'TERMS_VERSION_MISMATCH',
        'The Terms have been updated. Review the latest Terms and try again.',
        { currentVersion: this.deps.terms.currentVersion },
      );
    }
    assertPasswordPolicy(input.password);
    const passwordHash = await this.deps.passwordHasher.hash(input.password);

    return this.deps.uow.run(async () => {
      const account = await this.deps.accounts.registerAccount({
        email: input.email,
        displayName: input.displayName,
        passwordHash,
      });
      await this.deps.terms.acceptances.recordSignupAcceptance(account.id, input.acceptedTermsVersion);
      return this.deps.issuer.issue(account.id, meta);
    });
  }
}
