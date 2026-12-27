import { createFileRoute } from '@tanstack/react-router'
import { VenuePage } from '../stump/venues/ui/VenuePage.tsx'

export const Route = createFileRoute('/app/venues/$venueId')({
  validateSearch: (search: Record<string, unknown>): { item?: string; revision?: number } =>
    search.item === undefined && search.revision === undefined ? {} : {
      item: typeof search.item === 'string' ? search.item : '',
      revision: typeof search.revision === 'number' && Number.isSafeInteger(search.revision) ? search.revision : 0,
    },
  component: VenueRoute,
})

function VenueRoute() {
  const { venueId } = Route.useParams()
  const { item, revision } = Route.useSearch()
  return <VenuePage key={`${venueId}:${item}:${revision}`} venueId={venueId}
    selection={item === undefined ? undefined : { id: item, revision: revision ?? 0 }} />
}
