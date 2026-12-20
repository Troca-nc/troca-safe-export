import { notFound } from 'next/navigation'
import type { ReactNode } from 'react'

import { PRO_ADVERTISING_ENABLED } from '@/lib/features'

export default function PubliciteLayout({ children }: { children: ReactNode }) {
  if (!PRO_ADVERTISING_ENABLED) notFound()
  return children
}
