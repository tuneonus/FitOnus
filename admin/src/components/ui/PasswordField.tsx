'use client';

import React, { useId, useState } from 'react';
import { ArrowUpFromLine, Eye, EyeOff } from 'lucide-react';

interface PasswordFieldProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  /** `new-password` lets password managers offer to generate; `current-password` to fill. */
  autoComplete: 'current-password' | 'new-password';
  placeholder?: string;
  hint?: string;
  /** Field-level error. Marks the input invalid and is announced with it. */
  error?: string | null;
  /** Decorative icon shown inside the left edge of the input. */
  icon?: React.ReactNode;
  disabled?: boolean;
  required?: boolean;
  /** Use the taller 40px input, as on the sign-in page. */
  large?: boolean;
  inputRef?: React.Ref<HTMLInputElement>;
}

/**
 * Password input with a show/hide toggle and a Caps Lock warning, shared by sign-in and the
 * account & security modal so both behave and announce themselves the same way.
 */
export function PasswordField({
  label,
  value,
  onChange,
  autoComplete,
  placeholder,
  hint,
  error,
  icon,
  disabled = false,
  required = false,
  large = false,
  inputRef,
}: PasswordFieldProps) {
  const id = useId();
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const capsId = `${id}-caps`;

  const [visible, setVisible] = useState(false);
  const [capsLockOn, setCapsLockOn] = useState(false);

  // Caps Lock state is only readable from a keyboard event, so track it on key presses and clear
  // it on blur rather than leaving a stale warning on a field the user has left.
  const syncCapsLock = (e: React.KeyboardEvent<HTMLInputElement>) => {
    setCapsLockOn(e.getModifierState('CapsLock'));
  };

  const describedBy =
    [error ? errorId : null, capsLockOn ? capsId : null, hint ? hintId : null]
      .filter(Boolean)
      .join(' ') || undefined;

  return (
    <div>
      <label htmlFor={id} className="field-label">
        {label}
      </label>
      <div className="relative">
        {icon && (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-500 [&>svg]:h-4 [&>svg]:w-4"
          >
            {icon}
          </span>
        )}
        <input
          id={id}
          ref={inputRef}
          type={visible ? 'text' : 'password'}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={syncCapsLock}
          onKeyUp={syncCapsLock}
          onBlur={() => setCapsLockOn(false)}
          placeholder={placeholder}
          autoComplete={autoComplete}
          // Password fields should not be auto-corrected or capitalised on mobile keyboards.
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          disabled={disabled}
          required={required}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          className={`input pr-10 ${large ? 'h-10' : ''} ${icon ? 'pl-9' : ''} ${
            error ? 'input-invalid' : ''
          }`}
        />
        <button
          type="button"
          onClick={() => setVisible((v) => !v)}
          disabled={disabled}
          aria-label={`Show ${label.toLowerCase()}`}
          aria-pressed={visible}
          title={visible ? 'Hide password' : 'Show password'}
          className="absolute right-1.5 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-md text-ink-400 transition-colors hover:bg-ink-800 hover:text-ink-100 disabled:pointer-events-none disabled:opacity-50"
        >
          {visible ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
        </button>
      </div>

      {error && (
        <p id={errorId} role="alert" className="field-error">
          {error}
        </p>
      )}
      {capsLockOn && (
        <p id={capsId} className="mt-1.5 flex items-center gap-1.5 text-[11px] font-medium text-amber-300">
          <ArrowUpFromLine aria-hidden="true" className="h-3 w-3" />
          Caps Lock is on
        </p>
      )}
      {hint && !error && (
        <p id={hintId} className="field-hint">
          {hint}
        </p>
      )}
    </div>
  );
}
