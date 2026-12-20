'use client'

import { useRouter } from 'next/navigation'
import { useCallback, useMemo, useState, type FormEvent } from 'react'

import Header from '@/components/layout/Header'
import WelcomeToast from '@/components/onboarding/WelcomeToast'
import OnboardingToast from '@/components/onboarding/OnboardingToast'
import {
  AlertsCtaSection,
  HomeHeroSection,
  LocalProsSection,
  RecentListingsSection,
  TrustSection,
  UpcomingEventsSection,
} from '@/components/home/HomeSectionsV2'
import CategoryGridSection from '@/components/home/CategoryGridSection'
import { trackEvent } from '@/lib/analytics'
import { getUpcomingEvents } from '@/lib/data/bon-plans'
import { getHomeListings, getHomeNavigation, getHomePros } from '@/lib/data/home'
import type { HomeInitialData } from '@/lib/data/serverHome'
import type { LocalEvent } from '@/types/bon-plans'
import type { HomeCommune, HomeListing, HomePlatformStats, HomePro } from '@/types/home'

const navigation = getHomeNavigation()

export default function HomePage({ initialData }: { initialData: HomeInitialData }) {
  const router = useRouter()
  const [q, setQ] = useState('')
  const [communeSlug, setCommuneSlug] = useState('')
  const [communes] = useState<HomeCommune[]>(initialData.communes.data)
  const [platformStats] = useState<HomePlatformStats | null>(initialData.platformStats.data)
  const [listings, setListings] = useState<HomeListing[]>(initialData.listings.data)
  const [listingsLoading, setListingsLoading] = useState(false)
  const [listingsError, setListingsError] = useState(initialData.listings.error)
  const [events, setEvents] = useState<LocalEvent[]>(initialData.events.data)
  const [eventsLoading, setEventsLoading] = useState(false)
  const [eventsError, setEventsError] = useState(initialData.events.error)
  const [pros, setPros] = useState<HomePro[]>(initialData.pros.data)
  const [prosLoading, setProsLoading] = useState(false)
  const [prosError, setProsError] = useState(initialData.pros.error)

  const quickCategories = useMemo(() => navigation.categories.slice(0, 5), [])

  const loadListings = useCallback(async () => {
    setListingsLoading(true)
    setListingsError(false)
    try {
      setListings(await getHomeListings())
    } catch {
      setListings([])
      setListingsError(true)
    } finally {
      setListingsLoading(false)
    }
  }, [])

  const loadPros = useCallback(async () => {
    setProsLoading(true)
    setProsError(false)
    try {
      setPros(await getHomePros())
    } catch {
      setPros([])
      setProsError(true)
    } finally {
      setProsLoading(false)
    }
  }, [])

  const loadEvents = useCallback(async () => {
    setEventsLoading(true)
    setEventsError(false)
    try {
      setEvents(await getUpcomingEvents(4))
    } catch {
      setEvents([])
      setEventsError(true)
    } finally {
      setEventsLoading(false)
    }
  }, [])

  const handleSearch = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const term = q.trim()
    const params = new URLSearchParams()
    if (term) params.set('q', term)
    if (communeSlug) params.set('commune', communeSlug)
    if (term) {
      void trackEvent('listing_search', {
        query: term,
        commune: communeSlug || null,
        source: 'home_hero_submit',
      })
    }
    router.push(params.size ? `/annonces?${params.toString()}` : '/annonces')
  }

  return (
    <main className="min-h-screen bg-[var(--color-bg-page)] text-[var(--color-text-primary)]">
      <Header />
      <WelcomeToast />
      <OnboardingToast />

      <HomeHeroSection
        q={q}
        onQueryChange={setQ}
        communeSlug={communeSlug}
        onCommuneChange={setCommuneSlug}
        communes={communes}
        platformStats={platformStats}
        onSubmit={handleSearch}
        quickCategories={quickCategories}
      />

      <CategoryGridSection categories={navigation.categories} />

      <UpcomingEventsSection
        events={events}
        loading={eventsLoading}
        error={eventsError}
        onRetry={() => void loadEvents()}
      />

      <RecentListingsSection
        listings={listings}
        loading={listingsLoading}
        error={listingsError}
        onRetry={() => void loadListings()}
      />

      <TrustSection />

      <LocalProsSection
        pros={pros}
        loading={prosLoading}
        error={prosError}
        onRetry={() => void loadPros()}
      />

      <AlertsCtaSection />
    </main>
  )
}
