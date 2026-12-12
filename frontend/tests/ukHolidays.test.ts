import { describe, it, expect } from 'vitest'
import { closureName, isClosedDay } from '../src/lib/ukHolidays'

describe('closureName', () => {
  it('closes on the fixed days themselves', () => {
    expect(closureName('2026-12-25')).toBe('Christmas Day')
    expect(closureName('2026-12-26')).toBe('Boxing Day')
    expect(closureName('2027-01-01')).toBe("New Year's Day")
  })

  it('closes on Easter-derived days', () => {
    // Easter Sunday 2026 is 5 April.
    expect(closureName('2026-04-03')).toBe('Good Friday')
    expect(closureName('2026-04-06')).toBe('Easter Monday')
    // Easter Sunday 2027 is 28 March.
    expect(closureName('2027-03-26')).toBe('Good Friday')
    expect(closureName('2027-03-29')).toBe('Easter Monday')
  })

  it('closes on the Monday bank holidays', () => {
    expect(closureName('2026-05-04')).toBe('Early May bank holiday')
    expect(closureName('2026-05-25')).toBe('Spring bank holiday')
    expect(closureName('2026-08-31')).toBe('Summer bank holiday')
  })

  it('applies substitute days when Christmas falls on a weekend', () => {
    // 25 Dec 2027 is a Saturday, 26 Dec a Sunday: both move to Mon/Tue.
    expect(closureName('2027-12-27')).toBe('Christmas Day')
    expect(closureName('2027-12-28')).toBe('Boxing Day')
    // The actual days still close too.
    expect(isClosedDay('2027-12-25')).toBe(true)
    expect(isClosedDay('2027-12-26')).toBe(true)
  })

  it('applies the substitute day when New Year falls on a weekend', () => {
    // 1 Jan 2028 is a Saturday, so Monday 3 Jan is the substitute day.
    expect(closureName('2028-01-03')).toBe("New Year's Day")
    expect(isClosedDay('2028-01-01')).toBe(true)
  })

  it('leaves ordinary days open', () => {
    expect(closureName('2026-12-12')).toBeNull()
    expect(isClosedDay('2026-06-15')).toBe(false)
    expect(isClosedDay('2026-12-24')).toBe(false)
  })
})
