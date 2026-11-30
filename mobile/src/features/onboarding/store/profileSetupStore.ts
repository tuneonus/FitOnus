import { registerUserStore } from '@/services/user-session';
import { create } from 'zustand';

export type ProfileSetup = {
  name: string;
  sex: 'male' | 'female' | 'unspecified';
  dobDay: number;
  dobMonth: number;
  dobYear: number;
  heightCm: number;
  weightKg: number;
  experience: string;
  goal: string;
  place: string;
  daysPerWeek: number;
  equipment: string[];
  durationMin: number;
  diet: string;
  allergies: string[];
  cuisines: string[];
  healthAllowed: boolean;
  deviceConnected: boolean;
};

type ProfileSetupState = ProfileSetup & {
  update: (patch: Partial<ProfileSetup>) => void;
  toggleInList: (key: 'equipment' | 'allergies' | 'cuisines', value: string) => void;
  reset: () => void;
};

// Date of birth and goal start empty (NaN / '') so onboarding never submits a guessed age or goal: both change the
// member's calorie target. For a signed-in member, height and weight come from the profile (0 until entered).
const initialSetup: ProfileSetup = {
  name: '',
  sex: 'unspecified',
  dobDay: NaN,
  dobMonth: NaN,
  dobYear: NaN,
  heightCm: 170,
  weightKg: 70,
  experience: 'beginner',
  goal: '',
  place: 'gym',
  daysPerWeek: 3,
  equipment: [],
  durationMin: 45,
  diet: 'none',
  allergies: [],
  cuisines: [],
  healthAllowed: false,
  deviceConnected: false,
};

export const useProfileSetupStore = create<ProfileSetupState>((set, get) => ({
  ...initialSetup,
  update: (patch) => set(patch),
  toggleInList: (key, value) => {
    const list = get()[key];
    if (key === 'equipment') {
      set({
        equipment:
          value === 'None'
            ? list.includes('None')
              ? []
              : ['None']
            : list.includes(value)
              ? list.filter((v) => v !== value)
              : [...list.filter((v) => v !== 'None'), value],
      });
      return;
    }
    set({
      [key]: list.includes(value) ? list.filter((v) => v !== value) : [...list, value],
    } as Partial<ProfileSetup>);
  },
  reset: () => set(initialSetup),
}));

registerUserStore(useProfileSetupStore);
