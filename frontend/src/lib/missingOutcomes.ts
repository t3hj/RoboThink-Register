import { supabase } from './supabaseClient'

export interface MissingOutcomeRow {
  centre_id: string
  student_id: string
  date: string
}

/** PostgREST's code for "no such function": the database does not have the
 * get_missing_outcomes RPC yet, so the caller must fall back to the scans. */
const FUNCTION_NOT_FOUND = 'PGRST202'

export interface MissingOutcomesResult {
  /** Rows from the RPC, or null when the function does not exist yet. */
  rows: MissingOutcomeRow[] | null
  /** Any other failure: the dashboard shows its retry panel, as it does when
   * a scan fails today. */
  error: { message: string } | null
}

/** Ask Postgres for the missing-outcome list in one call, instead of paging
 * every present mark and every recorded outcome and joining them client-side.
 * Returns rows null (and no error) when the RPC has not been applied to the
 * live database yet — the caller falls back to the 90-day scans then. */
export async function loadMissingOutcomes(
  studentIds: string[],
  centreId: string | null,
  today: string,
): Promise<MissingOutcomesResult> {
  const { data, error } = await supabase.rpc('get_missing_outcomes', {
    p_centre_id: centreId,
    p_student_ids: studentIds,
    p_today: today,
  })
  if (!error) return { rows: (data ?? []) as MissingOutcomeRow[], error: null }
  if ((error as { code?: string }).code === FUNCTION_NOT_FOUND) return { rows: null, error: null }
  return { rows: null, error }
}
