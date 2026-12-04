import type { UnitOfWork } from '../../../../shared/application/unit-of-work.js';
import type { KeyedHasher } from '../../../../shared/security/keyed-hasher.js';
import { isWellFormedOtp, otpDigestInput, type PasswordResetSettings } from '../../domain/password-reset.js';
import { invalidResetCode } from '../errors.js';
import type { Clock, PasswordResetTokenRepository, UserAccountsPort } from '../ports.js';

/**
 * Checks the e-mailed 6-digit code WITHOUT redeeming it, so the app can show "code verified" before it asks
 * for the new password. The code stays valid; the final reset call verifies it again and consumes it.
 *
 * Wrong guesses are counted and committed exactly like in the reset itself (the same 5-guess cap), and every
 * unusable code gets the same error, so this endpoint is no easier to brute-force or to use for e-mail
 * enumeration than /reset-password.
 */
export class VerifyResetCodeUseCase {
  constructor(
    private readonly deps: {
      accounts: UserAccountsPort;
      tokens: PasswordResetTokenRepository;
      keyedHasher: KeyedHasher;
      uow: UnitOfWork;
      clock: Clock;
      settings: Pick<PasswordResetSettings, 'maxVerificationAttempts'>;
    },
  ) {}

  async execute(input: { email: string; otp: string }): Promise<void> {
    const { tokens, keyedHasher, accounts, uow } = this.deps;
    const max = this.deps.settings.maxVerificationAttempts;
    if (!isWellFormedOtp(input.otp)) throw invalidResetCode();

    const account = await accounts.findCredentialsByEmail(input.email);
    const ok = await uow.run(async () => {
      if (!account || account.status !== 'active') return false;
      await tokens.lockUser(account.id);
      const stored = await tokens.findActiveByUser(account.id, this.deps.clock(), max);
      if (!stored) return false;
      if (!keyedHasher.matches(otpDigestInput(stored.id, input.otp), stored.tokenHash)) {
        await tokens.recordFailedAttempt(stored.id);
        return false;
      }
      return true;
    });
    if (!ok) throw invalidResetCode();
  }
}
