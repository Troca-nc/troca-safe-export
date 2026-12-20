import 'server-only'

import { normalizeUpcomingEvents } from '@/lib/data/bon-plans'
import {
  normalizeHomeCommunes,
  normalizeHomeListing,
  normalizeHomePlatformStats,
  normalizeHomePro,
} from '@/lib/data/home'
import { serverPublicFetch } from '@/lib/serverPublicApi'
import type { LocalEvent } from '@/types/bon-plans'
import type { HomeCommune, HomeListing, HomePlatformStats, HomePro } from '@/types/home'

type InitialResource<T> = { data: T; error: boolean }

export type HomeInitialData = {
  communes: InitialResource<HomeCommune[]>
  platformStats: InitialResource<HomePlatformStats | null>
  listings: InitialResource<HomeListing[]>
  events: InitialResource<LocalEvent[]>
  pros: InitialResource<HomePro[]>
}

async function getJson(path: string) {
  const response = await serverPublicFetch(path, { next: { revalidate: 60 } })
  if (!response.ok) throw new Error(`Home API request failed with ${response.status}`)
  return response.json()
}

function resource<T>(result: PromiseSettledResult<T>, fallback: T): InitialResource<T> {
  return result.status === 'fulfilled'
    ? { data: result.value, error: false }
    : { data: fallback, error: true }
}

export async function getHomeInitialData(): Promise<HomeInitialData> {
  const [communes, platformStats, listings, events, pros] = await Promise.allSettled([
    getJson('/communes').then(normalizeHomeCommunes),
    getJson('/stats/platform').then(normalizeHomePlatformStats),
    getJson('/listings?limit=8&sort=date').then((payload) => {
      const rows = Array.isArray(payload?.data) ? payload.data : []
      return rows.map(normalizeHomeListing).filter((item): item is HomeListing => Boolean(item))
    }),
    getJson('/events?limit=24').then((payload) => normalizeUpcomingEvents(payload, 4)),
    getJson('/pros?limit=4&page=1').then((payload) => {
      const rows = Array.isArray(payload?.data) ? payload.data : []
      return rows.map(normalizeHomePro).filter((item): item is HomePro => Boolean(item)).slice(0, 4)
    }),
  ])

  return {
    communes: resource(communes, []),
    platformStats: resource(platformStats, null),
    listings: resource(listings, []),
    events: resource(events, []),
    pros: resource(pros, []),
  }
}
