import { createFileRoute } from '@tanstack/react-router'
import { HydrationUnit } from '../base/hydration/unit'
import { CalendarPage, VIEWS, type CalendarView } from '../stump/calendar/CalendarPage.tsx'

type Search = { date?: string; view?: CalendarView }

export const Route = createFileRoute('/app/calendar')({
  validateSearch: (search: Record<string, unknown>): Search => {
    const date = typeof search.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(search.date) ? search.date : ''
    const at = new Date(`${date}T00:00:00Z`)
    return {
      date: Number.isFinite(at.getTime()) && at.toISOString().slice(0, 10) === date ? date : undefined,
      view: typeof search.view === 'string' && Object.hasOwn(VIEWS, search.view) ? search.view as CalendarView : undefined,
    }
  },
  component: CalendarRoute,
})

function CalendarRoute() {
  const { date, view = 'month' } = Route.useSearch(), navigate = Route.useNavigate()
  return <HydrationUnit>
    <CalendarPage date={date ?? new Date().toISOString().slice(0, 10)} view={view}
      onNavigate={(nextDate, nextView) => void navigate({ search: { date: nextDate, view: nextView } })} />
  </HydrationUnit>
}
