import type { ImageSummary } from '../drafting/media.ts'

export const IDEA_STATES = ['new', 'shaping', 'ready', 'drafted', 'dropped'] as const
export type IdeaState = typeof IDEA_STATES[number]
export const IDEA_COLUMNS = ['new', 'shaping', 'ready', 'drafted'] as const

export interface Idea {
  id: string
  title: string
  notes: string
  links: string[]
  tags: string[]
  product_id: string | null
  product_name: string | null
  campaign: string | null
  owner_id: string
  owner_name: string | null
  state: IdeaState
  drop_reason: string | null
  draft: { kind: 'item' | 'master'; id: string } | null
  finding: { id: string; watch_id: string; url: string } | null
  media: ImageSummary[]
  revision: number
}
