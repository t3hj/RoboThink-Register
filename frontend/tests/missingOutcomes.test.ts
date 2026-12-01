import { describe, expect, it } from 'vitest'
import { computeMissingOutcomes } from '../src/lib/missingOutcomes'

const present = (student_id: string, date: string, session_type: string | null = 'regular', centre_id = 'centre') => ({
  centre_id,
  student_id,
  date,
  session_type,
})
const outcome = (student_id: string, date: string, centre_id = 'centre') => ({ centre_id, student_id, date })

describe('computeMissingOutcomes', () => {
  it('flags a regular present mark with no recorded outcome', () => {
    expect(computeMissingOutcomes([present('a', '2026-11-30')], [])).toEqual([
      { centre_id: 'centre', student_id: 'a', date: '2026-11-30' },
    ])
  })

  it('drops a present mark once its outcome is recorded', () => {
    expect(computeMissingOutcomes([present('a', '2026-11-30')], [outcome('a', '2026-11-30')])).toEqual([])
  })

  it('never flags a Creative Week session — it needs no lesson outcome', () => {
    expect(computeMissingOutcomes([present('a', '2026-11-30', 'creative_week')], [])).toEqual([])
  })

  it('an outcome for another student, date or centre does not cover the mark', () => {
    const marks = [present('a', '2026-11-30')]
    expect(computeMissingOutcomes(marks, [outcome('b', '2026-11-30')])).toHaveLength(1)
    expect(computeMissingOutcomes(marks, [outcome('a', '2026-12-01')])).toHaveLength(1)
    expect(computeMissingOutcomes(marks, [outcome('a', '2026-11-30', 'other-centre')])).toHaveLength(1)
  })

  it('a Creative Week session that did link a lesson is still not missing', () => {
    expect(
      computeMissingOutcomes([present('a', '2026-11-30', 'creative_week')], [outcome('a', '2026-11-30')]),
    ).toEqual([])
  })
})
