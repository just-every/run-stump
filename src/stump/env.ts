import type { Bindings } from '../auth.server'

/** The Worker bindings every Stump module reads. */
export interface StumpEnv extends Bindings {
  /** Optional installation secret for the Stack Exchange API's registered application quota. */
  STUMP_STACK_EXCHANGE_KEY?: string
}
