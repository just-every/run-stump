import values from './profile.json'

export const LAPSES = ['expire', 'reassign', 'next_slot'] as const
export type Lapse = typeof LAPSES[number]

interface VenueCategory {
  label: string
  options: string[]
}

const handoffLapse = LAPSES.find(value => value === values.handoffLapse)
if (!handoffLapse) throw new Error('src/stump/profile.json handoffLapse must be expire, reassign or next_slot.')

function readCategory(category: VenueCategory | null): VenueCategory | null {
  if (category !== null && (!category || typeof category.label !== 'string' || !category.label.trim() || !Array.isArray(category.options) || !category.options.length ||
    category.options.some(value => typeof value !== 'string' || !value || value !== value.trim() || value.length > 80) ||
    new Set(category.options).size !== category.options.length)) {
    throw new Error('src/stump/profile.json venues.category needs a label and unique, nonempty, trimmed options of up to 80 characters.')
  }
  return category
}

export const profile = { ...values, venues: { ...values.venues, category: readCategory(values.venues.category) }, handoffLapse }
