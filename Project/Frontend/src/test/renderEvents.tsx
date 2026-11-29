import type { ReactNode } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { render } from "@testing-library/react"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { EventDetailScreen } from "@/features/events/components/EventDetailScreen"
import { EventsListScreen } from "@/features/events/components/EventsListScreen"
import { MyEventsScreen } from "@/features/events/components/MyEventsScreen"

/**
 * The three Events routes on a memory router, as the application mounts
 * them (without the lazy chunks), for integration tests.
 */
export function renderEvents(path: string, extra?: ReactNode) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  })
  const view = render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/events" element={<EventsListScreen />} />
          <Route path="/events/mine" element={<MyEventsScreen />} />
          <Route path="/events/:eventId" element={<EventDetailScreen />} />
          <Route path="*" element={<p>elsewhere</p>} />
        </Routes>
        {extra}
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return { ...view, queryClient }
}
