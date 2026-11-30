'use client';

import React, { useState } from 'react';
import { Check, Pencil, Plus, Tags, Trash2, Wrench, X } from 'lucide-react';
import { Panel } from '@/components/ui/Panel';
import { Badge } from '@/components/ui/Badge';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { ErrorState } from '@/components/ui/ErrorState';
import { LoadingSpinner } from '@/components/ui/LoadingSpinner';
import { useToast } from '@/context/ToastContext';
import { workoutsApi } from '../api';
import type { ExerciseTaxonomy, TaxonomyKind, TaxonomyTerm } from '../types';

interface ExerciseTaxonomyPanelProps {
  taxonomy: ExerciseTaxonomy;
  isLoading: boolean;
  error: string | null;
  /** Reloads the taxonomy (and, through the caller, anything showing term names). */
  onChanged: () => Promise<void>;
}

const KIND_COPY: Record<TaxonomyKind, { title: string; singular: string; description: string; icon: React.ReactNode }> =
  {
    'muscle-groups': {
      title: 'Muscle groups',
      singular: 'muscle group',
      description: 'Assigned to exercises as primary or secondary targets and used by the library filters.',
      icon: <Tags />,
    },
    equipment: {
      title: 'Equipment',
      singular: 'equipment',
      description: 'One per exercise. Used by the library filters and workout generation.',
      icon: <Wrench />,
    },
  };

const NAME_MAX_LENGTH = 50;

function TermRow({
  kind,
  term,
  onSaved,
  onDelete,
}: {
  kind: TaxonomyKind;
  term: TaxonomyTerm;
  onSaved: () => Promise<void>;
  onDelete: (term: TaxonomyTerm) => void;
}) {
  const { toast } = useToast();
  const [isEditing, setIsEditing] = useState(false);
  const [name, setName] = useState(term.name);
  const [sortOrder, setSortOrder] = useState(String(term.sortOrder));
  const [isBusy, setIsBusy] = useState(false);

  const save = async (patch: { name?: string; sortOrder?: number; isActive?: boolean }, success: string) => {
    setIsBusy(true);
    try {
      await workoutsApi.updateTaxonomyTerm(kind, term.id, patch);
      toast.success(success);
      setIsEditing(false);
      await onSaved();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to update the term.');
    } finally {
      setIsBusy(false);
    }
  };

  const saveName = () => {
    const trimmed = name.trim();
    if (!trimmed || trimmed === term.name) {
      setName(term.name);
      setIsEditing(false);
      return;
    }
    void save({ name: trimmed }, `Renamed to "${trimmed}". Exercises using it show the new name.`);
  };

  const saveOrder = () => {
    const parsed = Number(sortOrder);
    if (!Number.isInteger(parsed) || parsed < 0 || parsed > 100_000) {
      setSortOrder(String(term.sortOrder));
      return;
    }
    if (parsed !== term.sortOrder) void save({ sortOrder: parsed }, `Moved "${term.name}".`);
  };

  return (
    <tr>
      <td className="pl-5">
        {isEditing ? (
          <div className="flex items-center gap-1.5">
            <label htmlFor={`term-name-${term.id}`} className="sr-only">
              Name
            </label>
            <input
              id={`term-name-${term.id}`}
              className="input h-8 py-1"
              value={name}
              maxLength={NAME_MAX_LENGTH}
              autoFocus
              disabled={isBusy}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') saveName();
                if (e.key === 'Escape') {
                  setName(term.name);
                  setIsEditing(false);
                }
              }}
            />
            <button type="button" className="btn btn-icon btn-sm btn-ghost" onClick={saveName} disabled={isBusy} aria-label="Save name">
              <Check className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              className="btn btn-icon btn-sm btn-ghost"
              onClick={() => {
                setName(term.name);
                setIsEditing(false);
              }}
              disabled={isBusy}
              aria-label="Cancel rename"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        ) : (
          <div className="min-w-0">
            <p className="truncate font-medium text-white">{term.name}</p>
            <p className="truncate font-mono text-xs text-ink-500">{term.slug}</p>
          </div>
        )}
      </td>
      <td className="text-ink-300">{term.exerciseCount}</td>
      <td>
        <label htmlFor={`term-order-${term.id}`} className="sr-only">
          Display order for {term.name}
        </label>
        <input
          id={`term-order-${term.id}`}
          type="number"
          min={0}
          max={100000}
          step={10}
          className="input h-8 w-20 py-1"
          value={sortOrder}
          disabled={isBusy}
          onChange={(e) => setSortOrder(e.target.value)}
          onBlur={saveOrder}
        />
      </td>
      <td>
        <Badge variant={term.isActive ? 'active' : 'neutral'} size="sm">
          {term.isActive ? 'Active' : 'Inactive'}
        </Badge>
      </td>
      <td className="pr-5">
        <div className="flex items-center justify-end gap-1">
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            disabled={isBusy}
            onClick={() =>
              void save(
                { isActive: !term.isActive },
                term.isActive
                  ? `"${term.name}" deactivated. Exercises keep it; it can no longer be newly assigned.`
                  : `"${term.name}" reactivated.`
              )
            }
          >
            {term.isActive ? 'Deactivate' : 'Activate'}
          </button>
          <button
            type="button"
            className="btn btn-icon btn-sm btn-ghost"
            disabled={isBusy || isEditing}
            onClick={() => setIsEditing(true)}
            aria-label={`Rename ${term.name}`}
          >
            <Pencil className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            className="btn btn-icon btn-sm btn-danger-ghost"
            disabled={isBusy || term.exerciseCount > 0}
            title={term.exerciseCount > 0 ? 'In use: deactivate it instead' : undefined}
            onClick={() => onDelete(term)}
            aria-label={`Delete ${term.name}`}
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </td>
    </tr>
  );
}

function TermSection({
  kind,
  terms,
  onChanged,
}: {
  kind: TaxonomyKind;
  terms: TaxonomyTerm[];
  onChanged: () => Promise<void>;
}) {
  const { toast } = useToast();
  const copy = KIND_COPY[kind];
  const [newName, setNewName] = useState('');
  const [isCreating, setIsCreating] = useState(false);
  const [toDelete, setToDelete] = useState<TaxonomyTerm | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = newName.trim();
    if (!name) return;
    setIsCreating(true);
    try {
      await workoutsApi.createTaxonomyTerm(kind, { name });
      toast.success(`Added ${copy.singular} "${name}".`);
      setNewName('');
      await onChanged();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : `Failed to add the ${copy.singular}.`);
    } finally {
      setIsCreating(false);
    }
  };

  const confirmDelete = async () => {
    if (!toDelete) return;
    setIsDeleting(true);
    try {
      await workoutsApi.deleteTaxonomyTerm(kind, toDelete.id);
      toast.success(`Deleted "${toDelete.name}".`);
      setToDelete(null);
      await onChanged();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to delete the term.');
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    <Panel title={copy.title} description={copy.description} icon={copy.icon} flush>
      <form onSubmit={create} className="flex gap-2 border-b border-ink-800 px-5 py-3">
        <label htmlFor={`new-${kind}`} className="sr-only">
          New {copy.singular}
        </label>
        <input
          id={`new-${kind}`}
          className="input"
          placeholder={`Add ${copy.singular}…`}
          value={newName}
          maxLength={NAME_MAX_LENGTH}
          disabled={isCreating}
          onChange={(e) => setNewName(e.target.value)}
        />
        <button type="submit" className="btn btn-primary" disabled={isCreating || !newName.trim()}>
          <Plus className="h-4 w-4" />
          Add
        </button>
      </form>
      <div className="table-scroll">
        <table className="data-table min-w-[560px]">
          <thead>
            <tr>
              <th scope="col" className="pl-5">
                Name
              </th>
              <th scope="col">Exercises</th>
              <th scope="col">Order</th>
              <th scope="col">Status</th>
              <th scope="col" className="pr-5 text-right">
                Actions
              </th>
            </tr>
          </thead>
          <tbody>
            {terms.map((term) => (
              // Keyed on the values a row edits, so a saved change resets the row's local inputs.
              <TermRow
                key={`${term.id}:${term.name}:${term.sortOrder}`}
                kind={kind}
                term={term}
                onSaved={onChanged}
                onDelete={setToDelete}
              />
            ))}
          </tbody>
        </table>
      </div>
      {toDelete && (
        <ConfirmDialog
          isOpen={Boolean(toDelete)}
          onClose={() => setToDelete(null)}
          onConfirm={confirmDelete}
          isBusy={isDeleting}
          title={`Delete ${copy.singular}?`}
          description="This permanently removes the term."
          confirmLabel="Delete"
          busyLabel="Deleting…"
        >
          <strong className="font-semibold text-white">{toDelete.name}</strong> is not used by any live exercise. If a
          deleted exercise still refers to it, the delete is refused; deactivate it instead.
        </ConfirmDialog>
      )}
    </Panel>
  );
}

/** Taxonomy management: add, rename, reorder, activate/deactivate and delete muscle groups and equipment. */
export function ExerciseTaxonomyPanel({ taxonomy, isLoading, error, onChanged }: ExerciseTaxonomyPanelProps) {
  if (isLoading) {
    return (
      <div className="flex h-60 items-center justify-center">
        <LoadingSpinner size="lg" label="Loading taxonomy…" />
      </div>
    );
  }
  if (error) return <ErrorState title="Couldn't load muscle groups and equipment" message={error} compact />;
  return (
    <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
      <TermSection kind="muscle-groups" terms={taxonomy.muscleGroups} onChanged={onChanged} />
      <TermSection kind="equipment" terms={taxonomy.equipment} onChanged={onChanged} />
    </div>
  );
}
