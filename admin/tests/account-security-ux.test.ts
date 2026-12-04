import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { getInitials } from '../src/lib/initials';
import {
  MIN_PASSWORD_LENGTH,
  checkPasswordChange,
  scorePasswordStrength,
} from '../src/features/auth/utils/password-policy';

describe('getInitials', () => {
  it('uses the first letter of the first and last word of a multi-word name', () => {
    assert.equal(getInitials('Asha Rao'), 'AR');
    assert.equal(getInitials('  maria  de la  cruz '), 'MC');
  });

  it('uses the first two letters of a single-word name', () => {
    assert.equal(getInitials('Prasanth'), 'PR');
    assert.equal(getInitials('x'), 'X');
  });

  it('falls back to the email local part when there is no usable name', () => {
    assert.equal(getInitials('', 'ops@fitonus.com'), 'OP');
    assert.equal(getInitials(null, 'a.b@fitonus.com'), 'AB');
    assert.equal(getInitials('   ', 'zed@fitonus.com'), 'ZE');
  });

  it('ignores punctuation and uses the fallback when nothing usable remains', () => {
    assert.equal(getInitials('(Test) User'), 'TU');
    assert.equal(getInitials('---', '@@@'), 'AD');
    assert.equal(getInitials(undefined, undefined, 'US'), 'US');
  });

  it('keeps non-latin letters whole instead of splitting surrogate pairs', () => {
    assert.equal(getInitials('अनिल कुमार'), 'अक');
    assert.equal(getInitials('𠮷野 家'), '𠮷家');
  });
});

describe('checkPasswordChange', () => {
  const valid = {
    currentPassword: 'OldPassword123!',
    newPassword: 'BrandNewPassword2026!',
    confirmPassword: 'BrandNewPassword2026!',
  };

  it('accepts a long, different, matching password', () => {
    const checks = checkPasswordChange(valid);
    assert.deepEqual(checks, {
      isMinLength: true,
      isDifferentFromCurrent: true,
      isMatching: true,
      isValid: true,
    });
  });

  it('enforces the 8-character minimum and nothing more', () => {
    assert.equal(MIN_PASSWORD_LENGTH, 8);
    const seven = checkPasswordChange({ ...valid, newPassword: 'abcdefg', confirmPassword: 'abcdefg' });
    assert.equal(seven.isMinLength, false);
    assert.equal(seven.isValid, false);

    // No complexity rules: eight lowercase letters are allowed by the backend policy.
    const eight = checkPasswordChange({ ...valid, newPassword: 'abcdefgh', confirmPassword: 'abcdefgh' });
    assert.equal(eight.isMinLength, true);
    assert.equal(eight.isValid, true);
  });

  it('rejects a new password equal to the current one', () => {
    const checks = checkPasswordChange({
      currentPassword: 'SamePassword1',
      newPassword: 'SamePassword1',
      confirmPassword: 'SamePassword1',
    });
    assert.equal(checks.isDifferentFromCurrent, false);
    assert.equal(checks.isValid, false);
  });

  it('rejects a mismatched or empty confirmation', () => {
    assert.equal(checkPasswordChange({ ...valid, confirmPassword: 'Different2026!!' }).isValid, false);
    assert.equal(checkPasswordChange({ ...valid, confirmPassword: '' }).isMatching, false);
  });

  it('requires the current password to be filled in', () => {
    assert.equal(checkPasswordChange({ ...valid, currentPassword: '   ' }).isValid, false);
    assert.equal(checkPasswordChange({ ...valid, currentPassword: '' }).isDifferentFromCurrent, false);
  });
});

describe('scorePasswordStrength', () => {
  it('reports passwords under the minimum as too short', () => {
    assert.deepEqual(scorePasswordStrength(''), { level: 0, label: 'Too short' });
    assert.deepEqual(scorePasswordStrength('Ab1!xyz'), { level: 0, label: 'Too short' });
  });

  it('keeps short single-class passwords weak', () => {
    assert.deepEqual(scorePasswordStrength('abcdefgh'), { level: 1, label: 'Weak' });
  });

  it('treats a repeated-character password as weak however long it is', () => {
    assert.equal(scorePasswordStrength('aaaaaaaaaaaaaaaaaaaaaaaa').level, 1);
    assert.equal(scorePasswordStrength('abababababababab').level, 1);
  });

  it('rewards variety on a short password and length on a simple one', () => {
    assert.equal(scorePasswordStrength('Abcdef12').label, 'Good'); // 8 chars, 3 classes
    assert.equal(scorePasswordStrength('abcdefghijkl').label, 'Good'); // 12 chars, 1 class
  });

  it('rates long, varied passwords as strong', () => {
    assert.equal(scorePasswordStrength('Correct-Horse-9').label, 'Strong'); // 15 chars, 4 classes
    assert.equal(scorePasswordStrength('Correct-Horse-Battery-9').label, 'Strong');
    assert.equal(scorePasswordStrength('abcdefghijklmnop').label, 'Strong'); // 16+ chars
  });
});
