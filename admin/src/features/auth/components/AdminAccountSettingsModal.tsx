'use client';

import React, { useEffect, useId, useRef, useState } from 'react';
import { Modal } from '@/components/ui/Modal';
import { PasswordField } from '@/components/ui/PasswordField';
import {
  Shield,
  KeyRound,
  CheckCircle2,
  Circle,
  Copy,
  Check,
  Lock,
  Loader2,
  AlertCircle,
} from 'lucide-react';
import { useToast } from '@/context/ToastContext';
import { ApiError } from '@/lib/api-client';
import { getInitials } from '@/lib/initials';
import { authApi } from '../api';
import { checkPasswordChange, scorePasswordStrength } from '../utils/password-policy';
import type { AdminUser } from '../types';

interface AdminAccountSettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  user: AdminUser | null;
}

const COPIED_FEEDBACK_MS = 2000;
const WRONG_CURRENT_PASSWORD = 'The current password entered is incorrect.';

// One colour per strength level (0-3), reused by the bar segments and the label.
const STRENGTH_TONES = [
  { bar: 'bg-rose-400', text: 'text-rose-300' },
  { bar: 'bg-amber-400', text: 'text-amber-300' },
  { bar: 'bg-brand-400', text: 'text-brand-300' },
  { bar: 'bg-emerald-400', text: 'text-emerald-300' },
] as const;

function ChecklistItem({ met, children }: { met: boolean; children: React.ReactNode }) {
  return (
    <li className="flex items-center gap-2">
      {met ? (
        <CheckCircle2 aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
      ) : (
        <Circle aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-ink-600" />
      )}
      <span className={met ? 'text-emerald-300' : 'text-ink-400'}>{children}</span>
      <span className="sr-only">{met ? '(met)' : '(not met)'}</span>
    </li>
  );
}

export function AdminAccountSettingsModal({
  isOpen,
  onClose,
  user,
}: AdminAccountSettingsModalProps) {
  const { toast } = useToast();
  const formId = useId();
  const currentPasswordRef = useRef<HTMLInputElement>(null);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [copiedId, setCopiedId] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  // A wrong current password belongs on that field; every other failure is form-wide.
  const [currentPasswordError, setCurrentPasswordError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const checks = checkPasswordChange({ currentPassword, newPassword, confirmPassword });
  const strength = scorePasswordStrength(newPassword);
  const strengthTone = STRENGTH_TONES[strength.level];
  const canSubmit = checks.isValid && !isSubmitting;

  // Drop the pending "Copied" reset if the modal unmounts before it fires.
  useEffect(
    () => () => {
      if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
    },
    [],
  );

  const clearErrors = () => {
    setCurrentPasswordError(null);
    setFormError(null);
  };

  const handleCopyId = async () => {
    if (!user?.id) return;
    try {
      await navigator.clipboard.writeText(user.id);
    } catch {
      // Clipboard access is refused on insecure origins or when permission is denied.
      toast.error('Could not copy the account ID. Select it and copy manually.');
      return;
    }
    setCopiedId(true);
    if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
    copiedTimerRef.current = setTimeout(() => setCopiedId(false), COPIED_FEEDBACK_MS);
  };

  const handleResetForm = () => {
    setCurrentPassword('');
    setNewPassword('');
    setConfirmPassword('');
    clearErrors();
  };

  const handleClose = () => {
    handleResetForm();
    onClose();
  };

  const handleSubmitPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;

    setIsSubmitting(true);
    clearErrors();

    try {
      const res = await authApi.changePassword({
        currentPassword,
        newPassword,
      });

      const revokedNotice =
        res.revokedSessions > 0
          ? ` (${res.revokedSessions} other active session${res.revokedSessions === 1 ? '' : 's'} revoked)`
          : '';
      toast.success(`Admin password updated successfully.${revokedNotice}`);
      handleResetForm();
    } catch (err) {
      // Errors stay inside the dialog, next to the field that caused them, rather than in a toast
      // behind the backdrop.
      if (err instanceof ApiError && (err.status === 422 || err.code === 'INVALID_CREDENTIALS')) {
        setCurrentPasswordError(WRONG_CURRENT_PASSWORD);
        currentPasswordRef.current?.focus();
      } else if (err instanceof ApiError && (err.status === 429 || err.code === 'RATE_LIMITED')) {
        setFormError('Too many password update attempts. Please try again later.');
      } else if (err instanceof Error) {
        setFormError(err.message);
      } else {
        setFormError('Failed to update password.');
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleClose}
      title="Account & security"
      description="Review your administrator profile and change your password."
      maxWidth="lg"
      footer={
        <>
          <button type="button" onClick={handleClose} className="btn btn-secondary">
            Close
          </button>
          <button type="submit" form={formId} disabled={!canSubmit} className="btn btn-primary">
            {isSubmitting ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                Updating…
              </>
            ) : (
              'Update password'
            )}
          </button>
        </>
      }
    >
      <div className="space-y-6">
        {/* Administrator profile */}
        <div className="card-inset p-4 sm:p-5">
          <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
            <div className="flex min-w-0 items-center gap-3.5">
              <div className="avatar h-12 w-12 rounded-xl text-sm text-brand-300">
                {getInitials(user?.displayName, user?.email)}
              </div>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-sm font-semibold text-white">
                    {user?.displayName || 'System Administrator'}
                  </h3>
                  <span className="inline-flex h-5 items-center gap-1 rounded-md bg-brand-500/10 px-1.5 text-[11px] font-semibold uppercase tracking-wider text-brand-300 ring-1 ring-inset ring-brand-500/25">
                    <Shield aria-hidden="true" className="h-3 w-3" />
                    {user?.role || 'Admin'}
                  </span>
                </div>
                <p className="mt-0.5 truncate text-xs text-ink-400">{user?.email}</p>
              </div>
            </div>

            {user?.id && (
              <div className="flex items-center gap-1.5 self-start rounded-lg border border-ink-800 bg-ink-950/60 px-2.5 py-1 text-xs sm:self-auto">
                <span className="font-mono text-[11px] text-ink-500">ID:</span>
                <span title={user.id} className="max-w-[120px] truncate font-mono text-[11px] text-ink-300">
                  {user.id}
                </span>
                <button
                  type="button"
                  onClick={handleCopyId}
                  title="Copy account ID"
                  aria-label={copiedId ? 'Account ID copied' : 'Copy account ID'}
                  className="rounded p-0.5 text-ink-400 transition-colors hover:bg-ink-800 hover:text-white"
                >
                  {copiedId ? (
                    <Check className="h-3 w-3 text-emerald-400" />
                  ) : (
                    <Copy className="h-3 w-3" />
                  )}
                </button>
              </div>
            )}
          </div>

          {user?.permissions && user.permissions.length > 0 && (
            <div className="mt-4 border-t border-ink-800 pt-3.5">
              <p className="eyebrow mb-2">Granted permissions</p>
              <ul className="flex flex-wrap gap-1.5">
                {user.permissions.map((perm) => (
                  <li
                    key={perm}
                    className="rounded-md bg-ink-800 px-1.5 py-0.5 font-mono text-[11px] text-ink-300 ring-1 ring-inset ring-ink-700"
                  >
                    {perm}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>

        {/* Password change */}
        <form
          id={formId}
          onSubmit={handleSubmitPassword}
          className="rounded-lg border border-ink-800 p-4 sm:p-5"
        >
          <div className="mb-4 flex items-center gap-2">
            <KeyRound aria-hidden="true" className="h-4 w-4 text-ink-400" />
            <h3 className="text-[13px] font-semibold text-white">Change password</h3>
          </div>

          {/* Lets password managers file the new password under this account. */}
          <input
            type="text"
            name="username"
            autoComplete="username"
            value={user?.email ?? ''}
            readOnly
            tabIndex={-1}
            aria-hidden="true"
            className="sr-only"
          />

          <div className="space-y-3.5">
            <PasswordField
              label="Current password"
              value={currentPassword}
              onChange={(value) => {
                setCurrentPassword(value);
                clearErrors();
              }}
              autoComplete="current-password"
              placeholder="Enter your current password"
              error={currentPasswordError}
              inputRef={currentPasswordRef}
              required
            />

            <div>
              <PasswordField
                label="New password"
                value={newPassword}
                onChange={(value) => {
                  setNewPassword(value);
                  clearErrors();
                }}
                autoComplete="new-password"
                placeholder="At least 8 characters"
                  required
              />

              {newPassword.length > 0 && (
                <div className="mt-2 flex items-center gap-3">
                  <div aria-hidden="true" className="flex flex-1 gap-1">
                    {[1, 2, 3].map((segment) => (
                      <span
                        key={segment}
                        className={`h-1 flex-1 rounded-full transition-colors ${
                          strength.level >= segment ? strengthTone.bar : 'bg-ink-800'
                        }`}
                      />
                    ))}
                  </div>
                  <p aria-live="polite" className={`w-16 text-right text-[11px] font-medium ${strengthTone.text}`}>
                    <span className="sr-only">Password strength: </span>
                    {strength.label}
                  </p>
                </div>
              )}
            </div>

            <PasswordField
              label="Confirm new password"
              value={confirmPassword}
              onChange={(value) => {
                setConfirmPassword(value);
                clearErrors();
              }}
              autoComplete="new-password"
              placeholder="Re-enter the new password"
              // Wait until the confirmation is as long as the new password, so the error does not
              // appear while the admin is still typing it.
              error={
                confirmPassword.length > 0 &&
                confirmPassword.length >= newPassword.length &&
                !checks.isMatching
                  ? 'Passwords do not match.'
                  : null
              }
              required
            />

            <ul className="card-inset space-y-1.5 p-3 text-xs" aria-label="Password requirements">
              <ChecklistItem met={checks.isMinLength}>At least 8 characters</ChecklistItem>
              <ChecklistItem met={checks.isDifferentFromCurrent}>
                Different from the current password
              </ChecklistItem>
              <ChecklistItem met={checks.isMatching}>Both new passwords match</ChecklistItem>
            </ul>

            <div className="alert alert-info text-xs">
              <Lock aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-ink-400" />
              <p>
                <span className="font-semibold">Other devices are signed out. </span>
                Changing your password ends every other active admin session and keeps this one.
              </p>
            </div>

            {formError && (
              <div role="alert" className="alert alert-error">
                <AlertCircle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
                <span className="flex-1">{formError}</span>
              </div>
            )}
          </div>
        </form>
      </div>
    </Modal>
  );
}
