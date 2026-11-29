import type { EquipmentRef, ExerciseMuscleRef } from './exercise-taxonomy.js';

export const EXERCISE_DIFFICULTIES = ['beginner', 'intermediate', 'advanced'] as const;
export type ExerciseDifficulty = (typeof EXERCISE_DIFFICULTIES)[number];

export interface ExerciseProps {
  id: string;
  name: string;
  description: string | null;
  instructions: string[];
  tips: string[];
  commonMistakes: string[];
  primaryMuscles: string[];
  secondaryMuscles: string[];
  equipment: string;
  /**
   * Taxonomy terms (migration 0042), primary first then secondary, each in order. Empty for an exercise that has no
   * link rows yet (written by code older than 0042): `primaryMuscles`/`secondaryMuscles` then come from the text copy.
   */
  muscleGroups?: readonly ExerciseMuscleRef[];
  /** The equipment term, or null when the exercise is not linked yet (then `equipment` is the text copy). */
  equipmentRef?: EquipmentRef | null;
  category: string;
  difficulty: ExerciseDifficulty;
  isCompound: boolean;
  /** External address an admin typed (http or https). */
  imageUrl: string | null;
  /** Key of an image an admin uploaded (`onusfit/exercises/<hex>.webp`); takes precedence over `imageUrl`. */
  imageKey?: string | null;
  videoUrl: string | null;
  createdBy: string | null;
  isSystem: boolean;
  createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
}

export class Exercise {
  readonly id: string;
  readonly name: string;
  readonly description: string | null;
  readonly instructions: readonly string[];
  readonly tips: readonly string[];
  readonly commonMistakes: readonly string[];
  readonly primaryMuscles: readonly string[];
  readonly secondaryMuscles: readonly string[];
  readonly equipment: string;
  readonly muscleGroups: readonly ExerciseMuscleRef[];
  readonly equipmentRef: EquipmentRef | null;
  readonly category: string;
  readonly difficulty: ExerciseDifficulty;
  readonly isCompound: boolean;
  readonly imageUrl: string | null;
  readonly imageKey: string | null;
  readonly videoUrl: string | null;
  readonly createdBy: string | null;
  readonly isSystem: boolean;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly deletedAt: Date | null;

  constructor(props: ExerciseProps) {
    this.id = props.id;
    this.name = props.name;
    this.description = props.description;
    this.instructions = Object.freeze([...props.instructions]);
    this.tips = Object.freeze([...props.tips]);
    this.commonMistakes = Object.freeze([...props.commonMistakes]);
    this.primaryMuscles = Object.freeze([...props.primaryMuscles]);
    this.secondaryMuscles = Object.freeze([...props.secondaryMuscles]);
    this.equipment = props.equipment;
    this.muscleGroups = Object.freeze((props.muscleGroups ?? []).map((ref) => ({ ...ref })));
    this.equipmentRef = props.equipmentRef ? { ...props.equipmentRef } : null;
    this.category = props.category;
    this.difficulty = props.difficulty;
    this.isCompound = props.isCompound;
    this.imageUrl = props.imageUrl;
    this.imageKey = props.imageKey ?? null;
    this.videoUrl = props.videoUrl;
    this.createdBy = props.createdBy;
    this.isSystem = props.isSystem;
    this.createdAt = props.createdAt;
    this.updatedAt = props.updatedAt;
    this.deletedAt = props.deletedAt;
  }
}
