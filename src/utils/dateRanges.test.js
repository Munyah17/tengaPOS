import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { DATE_PRESETS, getPresetRange, getRangeKey } from './dateRanges'

const PRESETS = DATE_PRESETS.map((p) => p.key).filter((k) => k !== 'custom')
const keyAt = (preset, date) => {
  vi.setSystemTime(date)
  return getRangeKey(preset, getPresetRange(preset))
}

describe('getRangeKey', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  // Regression: Reports refetched forever because its query key changed
  // between renders milliseconds apart.
  it.each(PRESETS)('is stable as time passes within a day: %s', (preset) => {
    const first = keyAt(preset, new Date(2026, 11, 22, 10, 0, 0, 0))
    expect(keyAt(preset, new Date(2026, 11, 22, 10, 0, 0, 1))).toEqual(first)
    expect(keyAt(preset, new Date(2026, 11, 22, 18, 30))).toEqual(first)
  })

  it('rolls over with the day, so yesterday\'s figures are never shown as today\'s', () => {
    expect(keyAt('today', new Date(2026, 11, 23, 9))).not.toEqual(keyAt('today', new Date(2026, 11, 22, 9)))
  })

  it('separates presets that share a start date', () => {
    const monday = new Date(2026, 11, 21, 9)
    expect(keyAt('today', monday)).not.toEqual(keyAt('this_week', monday))
  })

  it('distinguishes custom ranges by their end', () => {
    const start = new Date(2026, 11, 1)
    expect(getRangeKey('custom', { start, end: new Date(2026, 11, 5) }))
      .not.toEqual(getRangeKey('custom', { start, end: new Date(2026, 11, 6) }))
  })

  it('handles an incomplete custom range', () => {
    expect(getRangeKey('custom', null)).toEqual(['custom'])
  })
})
