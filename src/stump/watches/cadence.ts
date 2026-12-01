import profile from '../profile.json'

export const WATCH_INTERVAL = { minimum: 5, maximum: 1440 } as const
export const DEFAULT_WATCH_INTERVAL = profile.watchIntervalMinutes

if (!Number.isInteger(DEFAULT_WATCH_INTERVAL) ||
    DEFAULT_WATCH_INTERVAL < WATCH_INTERVAL.minimum || DEFAULT_WATCH_INTERVAL > WATCH_INTERVAL.maximum) {
  throw new Error('watchIntervalMinutes in src/stump/profile.json must be an integer from 5 to 1440.')
}
