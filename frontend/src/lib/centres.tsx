import { createContext, useContext, useEffect, useMemo, useState } from 'react'
import { supabase } from './supabaseClient'
import { useAuth } from './auth'
import { useBrand, type BrandId } from './brand'
import type { Centre, StaffCentre } from '../types'

const SELECTED_CENTRE_KEY = 'robothink.selectedCentreId'

interface CentreContextValue {
  centres: Centre[]
  assignedCentres: Centre[]
  activeCentres: Centre[]
  selectedCentreId: string | null
  selectedCentre: Centre | null
  isAllCentres: boolean
  loading: boolean
  error: string | null
  refresh: () => Promise<void>
  setSelectedCentreId: (centreId: string | null) => void
}

const CentreContext = createContext<CentreContextValue | null>(null)

function readStoredCentreId() {
  return typeof window === 'undefined' ? null : window.localStorage.getItem(SELECTED_CENTRE_KEY)
}

function errorMessage(failure: unknown): string {
  return failure instanceof Error ? failure.message : 'Unable to load centre access'
}

export function CentreProvider({ children }: { children: React.ReactNode }) {
  const { user, profile, role } = useAuth()
  const { activeBrand } = useBrand()
  const [centres, setCentres] = useState<Centre[]>([])
  const [assignments, setAssignments] = useState<StaffCentre[]>([])
  const [selectedCentreId, setSelectedCentreIdState] = useState<string | null>(readStoredCentreId)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  // Which brand / profile the loaded lists belong to. The centres list only
  // needs a brand, so it can load before the profile row arrives; the
  // assignments are keyed by the profile id and still wait for it.
  const [centresBrand, setCentresBrand] = useState<BrandId | null>(null)
  const [assignmentsProfileId, setAssignmentsProfileId] = useState<string | null>(null)

  const loadCentres = async (brand: BrandId) => {
    const { data, error: queryError } = await supabase.from('centres').select('*').eq('brand', brand).order('name')
    if (queryError) throw queryError
    return (data ?? []) as Centre[]
  }

  const loadAssignments = async (profileId: string) => {
    const { data, error: queryError } = await supabase.from('staff_centres').select('staff_id, centre_id, created_at').eq('staff_id', profileId)
    if (queryError) throw queryError
    return (data ?? []) as StaffCentre[]
  }

  const refresh = async () => {
    if (!profile) {
      setCentres([])
      setAssignments([])
      setCentresBrand(null)
      setAssignmentsProfileId(null)
      setLoading(false)
      return
    }
    setLoading(true)
    setError(null)
    try {
      const [nextCentres, nextAssignments] = await Promise.all([loadCentres(activeBrand), loadAssignments(profile.id)])
      setCentres(nextCentres)
      setAssignments(nextAssignments)
      setCentresBrand(activeBrand)
      setAssignmentsProfileId(profile.id)
    } catch (failure) {
      setError(errorMessage(failure))
      setCentres([])
      setAssignments([])
      setCentresBrand(null)
      setAssignmentsProfileId(null)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    let cancelled = false
    async function boot() {
      // Signed out: nothing to load.
      if (!user) {
        setCentres([])
        setAssignments([])
        setCentresBrand(null)
        setAssignmentsProfileId(null)
        setError(null)
        setLoading(false)
        return
      }
      const needsCentres = centresBrand !== activeBrand
      const needsAssignments = !!profile && assignmentsProfileId !== profile.id
      if (!needsCentres && !needsAssignments) {
        // Everything for this brand and profile is already loaded. Only
        // clear the spinner once the profile's assignments are in: pages
        // gate on this flag, so it must stay set while they are outstanding.
        if (!profile || assignmentsProfileId === profile.id) setLoading(false)
        return
      }
      if (needsCentres || needsAssignments) setLoading(true)
      setError(null)
      try {
        await Promise.all([
          // The centres list needs only a brand, so it starts as soon as
          // the session is known — while the profile fetch runs in parallel
          // in AuthProvider — instead of waiting for the profile row.
          needsCentres
            ? loadCentres(activeBrand).then((rows) => {
              if (cancelled) return
              setCentres(rows)
              setCentresBrand(activeBrand)
            })
            : Promise.resolve(),
          needsAssignments && profile
            ? loadAssignments(profile.id).then((rows) => {
              if (cancelled) return
              setAssignments(rows)
              setAssignmentsProfileId(profile.id)
            })
            : Promise.resolve(),
        ])
      } catch (failure) {
        if (cancelled) return
        setError(errorMessage(failure))
        setCentres([])
        setAssignments([])
        setCentresBrand(null)
        setAssignmentsProfileId(null)
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    void boot()
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id, profile?.id, activeBrand])

  const brandCentres = useMemo(() => centres.filter((centre) => centre.brand === activeBrand), [centres, activeBrand])
  const assignedIds = useMemo(() => new Set(assignments.map((assignment) => assignment.centre_id)), [assignments])
  const assignedCentres = useMemo(() => brandCentres.filter((centre) => assignedIds.has(centre.id)), [brandCentres, assignedIds])
  const activeCentres = useMemo(() => brandCentres.filter((centre) => centre.active), [brandCentres])
  const selectableCentres = role === 'admin' ? activeCentres : assignedCentres.filter((centre) => centre.active)
  const isAllCentres = role === 'admin' && selectedCentreId === null

  useEffect(() => {
    if (loading || !profile) return
    const availableIds = new Set(selectableCentres.map((centre) => centre.id))
    if (role === 'admin') {
      if (selectedCentreId !== null && !availableIds.has(selectedCentreId)) setSelectedCentreIdState(null)
      return
    }
    if (selectableCentres.length === 0) {
      setSelectedCentreIdState(null)
    } else if (!selectedCentreId || !availableIds.has(selectedCentreId)) {
      setSelectedCentreIdState(selectableCentres[0].id)
    }
  }, [loading, profile, role, selectedCentreId, selectableCentres])

  function setSelectedCentreId(centreId: string | null) {
    const next = role === 'admin' ? centreId : selectableCentres.some((centre) => centre.id === centreId) ? centreId : selectedCentreId
    setSelectedCentreIdState(next)
    if (typeof window !== 'undefined') {
      if (next) window.localStorage.setItem(SELECTED_CENTRE_KEY, next)
      else window.localStorage.removeItem(SELECTED_CENTRE_KEY)
    }
  }

  const selectedCentre = brandCentres.find((centre) => centre.id === selectedCentreId) ?? null

  return (
    <CentreContext.Provider
      value={{
        centres: brandCentres,
        assignedCentres,
        activeCentres,
        selectedCentreId,
        selectedCentre,
        isAllCentres,
        loading,
        error,
        refresh,
        setSelectedCentreId,
      }}
    >
      {children}
    </CentreContext.Provider>
  )
}

export function useCentres() {
  const context = useContext(CentreContext)
  if (!context) throw new Error('useCentres must be used within CentreProvider')
  return context
}
