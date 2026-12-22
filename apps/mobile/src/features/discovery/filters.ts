import { z } from 'zod';

import { profileKeys } from '@/features/profile/profileSteps';
import { read, rpc } from '@/lib/api';
import { queryClient } from '@/lib/queryClient';

// The six basic filters (FT-032; PRD C5), free on every plan. The server saves and applies them.
const row = z.object({
  seeking_genders: z.array(z.string()),
  age_min: z.number(),
  age_max: z.number(),
  max_distance_km: z.number(),
  go_further: z.boolean(),
  active_this_week: z.boolean(),
  complete_profiles_only: z.boolean(),
});
export type Filters = z.infer<typeof row>;

export const filtersKey = ['filters'];

// The deck's sliders. The last age stands for that age and over, which the server keeps as 99.
export const AGE = { min: 18, max: 60 };
export const KM = { min: 1, max: 150 };
const NO_LIMIT = 99;

export async function readFilters(): Promise<Filters> {
  const [saved] = await read(
    'discovery_preferences',
    `select=${Object.keys(row.shape).join(',')}`,
    z.array(row).length(1),
  );
  return { ...saved!, age_max: Math.min(saved!.age_max, AGE.max) };
}

// What a new member starts with. Who to date is their own answer, so Reset leaves it as it was saved.
export const defaults: Omit<Filters, 'seeking_genders'> = {
  age_min: AGE.min,
  age_max: AGE.max,
  max_distance_km: 25,
  go_further: false,
  active_this_week: false,
  complete_profiles_only: false,
};

// Saves them, then gets Discover's cards again.
export async function saveFilters(filters: Filters) {
  await rpc(
    'save_my_filters',
    {
      p_seeking: filters.seeking_genders,
      p_age_min: filters.age_min,
      p_age_max: filters.age_max === AGE.max ? NO_LIMIT : filters.age_max,
      p_max_distance_km: filters.max_distance_km,
      p_go_further: filters.go_further,
      p_active_this_week: filters.active_this_week,
      p_complete_profiles: filters.complete_profiles_only,
    },
    { schema: z.unknown(), kind: 'write' },
  );
  queryClient.setQueryData(filtersKey, filters);
  // Who to date is on Edit profile too.
  void queryClient.invalidateQueries({ queryKey: profileKeys.draft });
  void queryClient.resetQueries({ queryKey: ['discover'] });
}
