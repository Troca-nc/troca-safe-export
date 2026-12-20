// src/app/page.tsx
import type { Metadata } from 'next'
import { generateHomeMetadata } from '@/lib/seoHelpers'
import HomePage from '@/components/home/HomePage'
import { getHomeInitialData } from '@/lib/data/serverHome'

export const metadata: Metadata = generateHomeMetadata()
export const dynamic = 'force-dynamic'

export default async function Home() {
  const initialData = await getHomeInitialData()
  return <HomePage initialData={initialData} />
}
