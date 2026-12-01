import { describe, expect, it, vi } from 'vitest'
import { loadDashboardRpc, type DashboardRpcPayload } from '../src/lib/dashboardRpc'

const backend = vi.hoisted(() => ({
  data: null as unknown,
  error: null as { code?: string; message: string } | null,
  calls: [] as { name: string; params: Record<string, unknown> }[],
}))
vi.mock('../src/lib/supabaseClient', () => ({
  supabase: {
    rpc: (name: string, params: Record<string, unknown>) => {
      backend.calls.push({ name, params })
      return Promise.resolve({ data: backend.data, error: backend.error })
    },
  },
}))

const payload: DashboardRpcPayload = {
  students: [],
  pending_requests: 0,
  attendance: [],
  sessions_today: [],
  recent_lessons: [],
  progress: [],
  needs_action: [],
  feedback_outstanding: 0,
  recent_attendance: [],
  missing_outcomes: [],
}

describe('loadDashboardRpc', () => {
  it('returns the payload and passes the scope through', async () => {
    backend.data = payload
    backend.error = null
    backend.calls = []
    const result = await loadDashboardRpc('centre-a', 'robothink', '2026-10-29')
    expect(result).toEqual({ payload, error: null })
    expect(backend.calls).toEqual([
      { name: 'get_dashboard_data', params: { p_centre_id: 'centre-a', p_brand: 'robothink', p_today: '2026-10-29' } },
    ])
  })

  it('returns no payload and no error when the function has not been applied yet', async () => {
    backend.data = null
    backend.error = { code: 'PGRST202', message: 'Could not find the function' }
    const result = await loadDashboardRpc(null, 'creative_iq', '2026-10-29')
    expect(result).toEqual({ payload: null, error: null })
  })

  it('returns the error for any other failure', async () => {
    backend.data = null
    backend.error = { code: '500', message: 'Boom' }
    const result = await loadDashboardRpc('centre-a', 'robothink', '2026-10-29')
    expect(result).toEqual({ payload: null, error: { code: '500', message: 'Boom' } })
  })

  it('treats a response that is not a dashboard payload as an error', async () => {
    backend.data = [{ student_id: 'a', centre_id: 'a', date: '2026-10-29' }]
    backend.error = null
    const result = await loadDashboardRpc('centre-a', 'robothink', '2026-10-29')
    expect(result.payload).toBeNull()
    expect(result.error?.message).toContain('unexpected shape')
  })
})
