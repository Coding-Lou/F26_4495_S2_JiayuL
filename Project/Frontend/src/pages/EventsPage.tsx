import { EventsListScreen } from "@/features/events/components/EventsListScreen"

/**
 * Route `/events`: group event discovery (FEATURE-015). Protected, and its
 * own lazily loaded chunk, in the trip shell outside the application layout.
 */
export function EventsPage() {
  return <EventsListScreen />
}
