'use client';

import React, { useId } from 'react';
import { MAX_CUSTOM_DAYS, MAX_NOTE_LENGTH } from '../types';
import type { ValidityDraft, ValidityKind } from '../utils/format';

const VALIDITY_OPTIONS: ReadonlyArray<{ value: ValidityKind; label: string }> = [
  { value: 'monthly', label: '1 month' },
  { value: 'yearly', label: '1 year' },
  { value: 'days', label: 'Number of days' },
  { value: 'until', label: 'Until a date' },
];

export function Field({
  label,
  hint,
  children,
  htmlFor,
}: {
  label: string;
  hint?: React.ReactNode;
  children: React.ReactNode;
  htmlFor: string;
}) {
  return (
    <div className="space-y-1.5">
      <label htmlFor={htmlFor} className="field-label">
        {label}
      </label>
      {children}
      {hint ? <p className="field-hint">{hint}</p> : null}
    </div>
  );
}

export function ValidityFields({
  value,
  onChange,
  label = 'Validity',
  hint,
}: {
  value: ValidityDraft;
  onChange: (next: ValidityDraft) => void;
  label?: string;
  hint?: string;
}) {
  const id = useId();
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <Field label={label} htmlFor={`${id}-kind`} hint={hint}>
        <select
          id={`${id}-kind`}
          className="input"
          value={value.kind}
          onChange={(event) => onChange({ ...value, kind: event.target.value as ValidityKind })}
        >
          {VALIDITY_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </Field>
      {value.kind === 'days' ? (
        <Field label="Days" htmlFor={`${id}-days`} hint={`1 to ${MAX_CUSTOM_DAYS}.`}>
          <input
            id={`${id}-days`}
            type="number"
            min={1}
            max={MAX_CUSTOM_DAYS}
            step={1}
            className="input"
            value={value.days}
            onChange={(event) => onChange({ ...value, days: event.target.value })}
          />
        </Field>
      ) : null}
      {value.kind === 'until' ? (
        <Field label="Expires on" htmlFor={`${id}-until`} hint="Access ends at the end of this day (UTC).">
          <input
            id={`${id}-until`}
            type="date"
            className="input"
            value={value.until}
            onChange={(event) => onChange({ ...value, until: event.target.value })}
          />
        </Field>
      ) : null}
    </div>
  );
}

export function NoteField({
  label,
  value,
  onChange,
  required = false,
  placeholder,
}: {
  label: string;
  value: string;
  onChange: (next: string) => void;
  required?: boolean;
  placeholder?: string;
}) {
  const id = useId();
  return (
    <Field
      label={required ? label : `${label} (optional)`}
      htmlFor={id}
      hint={`${value.length}/${MAX_NOTE_LENGTH}. Recorded in the subscription history and audit log.`}
    >
      <textarea
        id={id}
        rows={3}
        maxLength={MAX_NOTE_LENGTH}
        required={required}
        className="input"
        placeholder={placeholder}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </Field>
  );
}

export function FormError({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <p role="alert" className="alert alert-error text-[13px]">
      {message}
    </p>
  );
}
