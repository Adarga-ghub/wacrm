import { describe, expect, it } from 'vitest'
import { activeUrgencySeconds, urgencyRemainingSeconds } from './urgency-gift'

describe('activeUrgencySeconds', () => {
  it('is 0 when the urgency block is off or has no length', () => {
    expect(activeUrgencySeconds(undefined)).toBe(0)
    expect(activeUrgencySeconds({ urgency: { enabled: false, minutes: 59 } })).toBe(0)
    expect(activeUrgencySeconds({ urgency: { enabled: true } })).toBe(0)
  })

  it('counts hours, minutes and seconds', () => {
    expect(activeUrgencySeconds({ urgency: { enabled: true, minutes: 59, seconds: 59 } })).toBe(3599)
    expect(activeUrgencySeconds({ urgency: { enabled: true, hours: 1 } })).toBe(3600)
  })
})

describe('urgencyRemainingSeconds', () => {
  const start = new Date('2026-12-11T12:00:00Z')

  it('keeps counting from the first visit', () => {
    const thirtyMinLater = start.getTime() + 30 * 60 * 1000
    expect(urgencyRemainingSeconds(3599, start, thirtyMinLater)).toBe(1799)
  })

  it('stops at 0 once the countdown ran out', () => {
    const twoHoursLater = start.getTime() + 2 * 3600 * 1000
    expect(urgencyRemainingSeconds(3599, start, twoHoursLater)).toBe(0)
  })

  it('never exceeds the configured length (clock skew)', () => {
    const before = start.getTime() - 60 * 1000
    expect(urgencyRemainingSeconds(3599, start, before)).toBe(3599)
  })
})
