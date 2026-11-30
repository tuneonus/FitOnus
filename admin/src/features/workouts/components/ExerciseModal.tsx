'use client';

import React, { useState } from 'react';
import { Modal } from '@/components/ui/Modal';
import { ImageThumbnail } from '../../media/components/ImageThumbnail';
import { ImageUploadField } from '../../media/components/ImageUploadField';
import { EXERCISE_UNCONFIGURED_ADVICE, type UploadedImageRef } from '../../media/image-upload';
import { workoutsApi } from '../api';
import {
  externalUrlProblem,
  externalUrlWarning,
  imageSource,
  imageSourceNote,
  initialExternalImageUrl,
  initialUploadedImage,
  isHttpUrl,
} from '../image-logic';
import {
  assignableTerms,
  initialEquipmentId,
  initialMuscleSelection,
  namesForIds,
  toggleMuscle,
  type MuscleSelection,
} from '../taxonomy-logic';
import type {
  Exercise,
  CreateExerciseInput,
  ExerciseTaxonomy,
  MuscleRole,
  TaxonomyTerm,
  UpdateExerciseInput,
} from '../types';
import { BRAND } from '@/lib/brand';

interface ExerciseModalProps {
  isOpen: boolean;
  onClose: () => void;
  exercise: Exercise | null; // null for Create, non-null for Edit
  onSubmit: (data: CreateExerciseInput | UpdateExerciseInput) => Promise<void>;
  /** Managed muscle groups and equipment the exercise is assigned from. */
  taxonomy: ExerciseTaxonomy;
  isTaxonomyLoading: boolean;
}

/** Toggle chips for one muscle role. A muscle chosen in the other role is taken out of it (backend rule). */
function MuscleRolePicker({
  role,
  label,
  terms,
  selection,
  onToggle,
}: {
  role: MuscleRole;
  label: string;
  terms: readonly TaxonomyTerm[];
  selection: MuscleSelection;
  onToggle: (id: string, role: MuscleRole) => void;
}) {
  const chosen = selection[role];
  return (
    <fieldset>
      <legend className="field-label">{label}</legend>
      {terms.length === 0 ? (
        <p className="text-xs text-ink-400">No muscle groups yet. Add them in the Taxonomy tab.</p>
      ) : (
        <div className="flex flex-wrap gap-1.5">
          {terms.map((term) => {
            const selected = chosen.includes(term.id);
            const position = chosen.indexOf(term.id) + 1;
            return (
              <button
                key={term.id}
                type="button"
                aria-pressed={selected}
                onClick={() => onToggle(term.id, role)}
                className={`btn btn-sm ${selected ? 'btn-primary' : 'btn-secondary'}`}
              >
                {selected && chosen.length > 1 ? `${position}. ` : ''}
                {term.name}
                {term.isActive ? '' : ' (inactive)'}
              </button>
            );
          })}
        </div>
      )}
    </fieldset>
  );
}

function ExerciseForm({
  exercise,
  onClose,
  onSubmit,
  taxonomy,
}: {
  exercise: Exercise | null;
  onClose: () => void;
  onSubmit: (data: CreateExerciseInput | UpdateExerciseInput) => Promise<void>;
  taxonomy: ExerciseTaxonomy;
}) {
  const isEditing = Boolean(exercise);

  const [name, setName] = useState(exercise?.name || '');
  const [description, setDescription] = useState(exercise?.description || '');
  const [category, setCategory] = useState<string>(exercise?.category || 'strength');
  // Muscles and equipment are picked from the managed taxonomy by term id; names are sent, as the API expects.
  const [initialMuscles] = useState(() => initialMuscleSelection(exercise, taxonomy.muscleGroups));
  const [muscles, setMuscles] = useState<MuscleSelection>(initialMuscles.selection);
  const [equipmentId, setEquipmentId] = useState(() => initialEquipmentId(exercise, taxonomy.equipment));
  // Inactive terms stay pickable only when this exercise already has them.
  const muscleOptions = assignableTerms(taxonomy.muscleGroups, [
    ...initialMuscles.selection.primary,
    ...initialMuscles.selection.secondary,
  ]);
  const [initialEquipment] = useState(equipmentId);
  const equipmentOptions = assignableTerms(taxonomy.equipment, initialEquipment ? [initialEquipment] : []);
  const [difficulty, setDifficulty] = useState<Exercise['difficulty']>(
    exercise?.difficulty || 'intermediate'
  );
  const [isCompound, setIsCompound] = useState<boolean>(exercise?.isCompound ?? false);
  const [instructions, setInstructions] = useState(exercise?.instructions?.join('\n') || '');
  const [tips, setTips] = useState(exercise?.tips?.join('\n') || '');
  const [commonMistakes, setCommonMistakes] = useState(
    exercise?.commonMistakes?.join('\n') || ''
  );
  const [videoUrl, setVideoUrl] = useState(exercise?.videoUrl || '');
  // The external address that was typed (not the picture that is displayed, which may be the uploaded one).
  const [imageUrl, setImageUrl] = useState(initialExternalImageUrl(exercise));
  // The picture an admin uploaded. It wins over the external address; removing it brings the address back.
  const [image, setImage] = useState<UploadedImageRef | null>(initialUploadedImage(exercise));
  const [imageBusy, setImageBusy] = useState(false);

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const imageUrlWarning = externalUrlWarning(imageUrl);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    // A picture is still being uploaded: saving now would save the exercise without it.
    if (imageBusy) return;
    if (!name.trim()) {
      setError('Exercise name is required.');
      return;
    }

    const parsedPrimary = namesForIds(muscles.primary, taxonomy.muscleGroups);
    if (parsedPrimary.length === 0) {
      setError('Choose at least one primary muscle group.');
      return;
    }
    const equipmentName = taxonomy.equipment.find((term) => term.id === equipmentId)?.name;
    if (!equipmentName) {
      setError('Choose the equipment.');
      return;
    }

    const parsedInstructions = instructions
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);

    if (parsedInstructions.length === 0) {
      setError('At least one instruction step is required.');
      return;
    }

    const videoProblem = externalUrlProblem(videoUrl, 'Video URL');
    if (videoProblem) {
      setError(videoProblem);
      return;
    }

    const imageProblem = externalUrlProblem(imageUrl, 'Image URL');
    if (imageProblem) {
      setError(imageProblem);
      return;
    }

    setIsSubmitting(true);
    setError(null);

    try {
      const parsedSecondary = namesForIds(muscles.secondary, taxonomy.muscleGroups);

      const parsedTips = tips
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean);

      const parsedMistakes = commonMistakes
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean);

      const payload: CreateExerciseInput = {
        name: name.trim(),
        description: description.trim() || null,
        category: category.trim(),
        primaryMuscles: parsedPrimary,
        primaryMuscle: parsedPrimary[0],
        secondaryMuscles: parsedSecondary,
        equipment: equipmentName,
        difficulty,
        isCompound,
        instructions: parsedInstructions,
        tips: parsedTips,
        commonMistakes: parsedMistakes,
        videoUrl: videoUrl.trim() || null,
        imageUrl: imageUrl.trim() || null,
        // The key of the uploaded picture, or null for none (which also removes a previous upload).
        imageKey: image?.key ?? null,
      };

      await onSubmit(payload);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save exercise.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      {error && (
        <div className="alert alert-error">
          {error}
        </div>
      )}

      {/* Row 1: Name & Category */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div>
          <label htmlFor="exercisemodal-field-1" className="field-label">
            Exercise Name *
          </label>
          <input
            id="exercisemodal-field-1"
            type="text"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Barbell Bench Press"
            className="input"
          />
        </div>

        <div>
          <label htmlFor="exercisemodal-field-2" className="field-label">
            Category
          </label>
          <select
            id="exercisemodal-field-2"
            value={category}
            onChange={(e) => setCategory(e.target.value)}
            className="input"
          >
            <option value="strength">Strength</option>
            <option value="hypertrophy">Hypertrophy</option>
            <option value="endurance">Endurance</option>
            <option value="mobility">Mobility</option>
            <option value="cardio">Cardio</option>
          </select>
        </div>
      </div>

      {/* Row 2: Muscle groups (primary and secondary), from the managed taxonomy */}
      <div className="space-y-3">
        {initialMuscles.unmatched.length > 0 && (
          <div className="alert alert-warning">
            Saved muscles without a managed term: {initialMuscles.unmatched.join(', ')}. Add them in the Taxonomy tab
            or choose terms below; they are replaced when you save.
          </div>
        )}
        <MuscleRolePicker
          role="primary"
          label="Primary muscles *"
          terms={muscleOptions}
          selection={muscles}
          onToggle={(id, role) => setMuscles((current) => toggleMuscle(current, id, role))}
        />
        <MuscleRolePicker
          role="secondary"
          label="Secondary muscles"
          terms={muscleOptions}
          selection={muscles}
          onToggle={(id, role) => setMuscles((current) => toggleMuscle(current, id, role))}
        />
      </div>

      {/* Row 3: Equipment, Difficulty */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <div>
          <label htmlFor="exercisemodal-field-5" className="field-label">
            Equipment *
          </label>
          <select
            id="exercisemodal-field-5"
            required
            value={equipmentId}
            onChange={(e) => setEquipmentId(e.target.value)}
            className="input"
          >
            <option value="" disabled>
              Choose equipment…
            </option>
            {equipmentOptions.map((term) => (
              <option key={term.id} value={term.id}>
                {term.isActive ? term.name : `${term.name} (inactive)`}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor="exercisemodal-field-6" className="field-label">
            Difficulty
          </label>
          <select
            id="exercisemodal-field-6"
            value={difficulty}
            onChange={(e) => setDifficulty(e.target.value as Exercise['difficulty'])}
            className="input"
          >
            <option value="beginner">Beginner</option>
            <option value="intermediate">Intermediate</option>
            <option value="advanced">Advanced</option>
          </select>
        </div>
      </div>

      {/* Row 4: Compound Movement Toggle & Description */}
      <div className="flex items-center gap-3 py-1">
        <label className="relative inline-flex items-center cursor-pointer">
          <input
            type="checkbox"
            checked={isCompound}
            onChange={(e) => setIsCompound(e.target.checked)}
            className="sr-only peer"
          />
          <div className="w-9 h-5 bg-ink-800 ring-1 ring-inset ring-ink-700 peer-focus-visible:ring-2 peer-focus-visible:ring-brand-500/60 peer-focus-visible:ring-offset-2 peer-focus-visible:ring-offset-ink-900 rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-ink-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-brand-500"></div>
          <span className="ml-2.5 text-xs font-medium text-ink-300">
            Compound Movement (engages multiple joint groups)
          </span>
        </label>
      </div>

      <div>
        <label htmlFor="exercisemodal-field-7" className="field-label">
          Description
        </label>
        <textarea
            id="exercisemodal-field-7"
          rows={2}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="Brief overview of the exercise and primary stimulus..."
          className="input"
        />
      </div>

      {/* Row 4: Instructions, Tips & Common Mistakes */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        <div>
          <label htmlFor="exercisemodal-field-8" className="field-label">
            Instructions * (one per line)
          </label>
          <textarea
            id="exercisemodal-field-8"
            rows={4}
            value={instructions}
            onChange={(e) => setInstructions(e.target.value)}
            placeholder="1. Lie flat on bench&#10;2. Grip barbell with medium width&#10;3. Lower bar smoothly to chest"
            className="input font-mono"
          />
        </div>

        <div>
          <label htmlFor="exercisemodal-field-9" className="field-label">
            Form Tips & Cues (one per line)
          </label>
          <textarea
            id="exercisemodal-field-9"
            rows={4}
            value={tips}
            onChange={(e) => setTips(e.target.value)}
            placeholder="Keep feet planted firmly&#10;Maintain slight arch in lower back&#10;Do not bounce bar off ribcage"
            className="input font-mono"
          />
        </div>

        <div>
          <label htmlFor="exercisemodal-field-10" className="field-label">
            Common Mistakes (one per line)
          </label>
          <textarea
            id="exercisemodal-field-10"
            rows={4}
            value={commonMistakes}
            onChange={(e) => setCommonMistakes(e.target.value)}
            placeholder="Flaring elbows outward&#10;Lifting hips off the bench&#10;Incomplete lockout"
            className="input font-mono"
          />
        </div>
      </div>

      {/* Row 5: Image (uploaded or external) and video (optional) */}
      <div className="space-y-4">
        <ImageUploadField
          value={image}
          onChange={setImage}
          onBusyChange={setImageBusy}
          disabled={isSubmitting}
          upload={workoutsApi.uploadExerciseImage}
          unconfiguredAdvice={EXERCISE_UNCONFIGURED_ADVICE}
          label="Exercise image"
          previewAlt="Preview of the exercise image"
          hint="Resized to at most 1600 px and shown in the app's exercise library. Uploaded images are public: only use pictures that anyone may see."
        />

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label htmlFor="exercisemodal-field-12" className="field-label">
              Image address (optional)
            </label>
            <div className="flex items-start gap-3">
              <input
                id="exercisemodal-field-12"
                type="url"
                value={imageUrl}
                onChange={(e) => setImageUrl(e.target.value)}
                placeholder="https://..."
                className="input"
              />
              {isHttpUrl(imageUrl.trim()) && (
                <ImageThumbnail key={imageUrl.trim()} imageUrl={imageUrl.trim()} sizeClass="h-10 w-10" sizes="2.5rem" />
              )}
            </div>
            <p className="field-hint">{imageSourceNote(imageSource(image, imageUrl))}</p>
            {imageUrlWarning && (
              <div role="status" className="alert alert-warning mt-2">
                {imageUrlWarning}
              </div>
            )}
          </div>

          <div>
            <label htmlFor="exercisemodal-field-11" className="field-label">
              Video Demonstration URL (optional)
            </label>
            <input
              id="exercisemodal-field-11"
              type="url"
              value={videoUrl}
              onChange={(e) => setVideoUrl(e.target.value)}
              placeholder="https://..."
              className="input"
            />
          </div>
        </div>
      </div>

      {/* Footer Actions */}
      <div className="form-actions">
        <button
          type="button"
          onClick={onClose}
          disabled={isSubmitting}
          className="btn btn-secondary"
        >
          Cancel
        </button>
        <button
          type="submit"
          disabled={isSubmitting || imageBusy}
          className="btn btn-primary"
        >
          {isSubmitting ? 'Saving…' : imageBusy ? 'Uploading image…' : isEditing ? 'Update Exercise' : 'Create Exercise'}
        </button>
      </div>
    </form>
  );
}

export function ExerciseModal({
  isOpen,
  onClose,
  exercise,
  onSubmit,
  taxonomy,
  isTaxonomyLoading,
}: ExerciseModalProps) {
  const isEditing = Boolean(exercise);

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={isEditing ? 'Edit exercise' : 'Add exercise'}
      description={
        isEditing
          ? `Modify verified exercise details in the global ${BRAND.productName} library.`
          : 'Add a new verified exercise to the global library with form cues and targets.'
      }
      maxWidth="2xl"
    >
      {/* Remounted once the taxonomy arrives, so the editor's starting muscles and equipment are matched to terms. */}
      <ExerciseForm
        key={`${exercise?.id || 'new'}:${isTaxonomyLoading ? 'loading' : 'ready'}`}
        exercise={exercise}
        onClose={onClose}
        onSubmit={onSubmit}
        taxonomy={taxonomy}
      />
    </Modal>
  );
}
