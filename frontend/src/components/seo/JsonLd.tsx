import { FACEBOOK_PAGE_URL, SITE_URL } from '@/types/seo.types'

interface JsonLdProps {
  data: Record<string, unknown> | Record<string, unknown>[]
}

export default function JsonLd({ data }: JsonLdProps) {
  return <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(data) }} />
}

export function buildOrganizationSchema() {
  return {
    '@context': 'https://schema.org',
    '@type': 'Organization',
    name: 'Kalico',
    url: SITE_URL,
    logo: `${SITE_URL}/brand/kalico1.svg`,
    description: 'Plateforme de petites annonces en Nouvelle-Calédonie',
    address: {
      '@type': 'PostalAddress',
      addressLocality: 'Nouméa',
      addressRegion: 'Nouvelle-Calédonie',
      addressCountry: 'NC',
    },
    contactPoint: {
      '@type': 'ContactPoint',
      contactType: 'customer support',
      email: 'contact@kalico.nc',
      availableLanguage: 'French',
    },
    sameAs: [FACEBOOK_PAGE_URL],
  }
}

export function buildWebSiteSchema() {
  return {
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    name: 'Kalico',
    url: SITE_URL,
    description: 'Petites annonces Nouvelle-Calédonie',
    potentialAction: {
      '@type': 'SearchAction',
      target: {
        '@type': 'EntryPoint',
        urlTemplate: `${SITE_URL}/annonces?q={search_term_string}`,
      },
      'query-input': 'required name=search_term_string',
    },
  }
}

export function buildProductSchema(annonce: {
  id: number
  titre: string
  description: string
  prix: number | null
  commune: string | null
  images: { url: string }[]
  user: { prenom: string }
  created_at: string
}) {
  return {
    '@context': 'https://schema.org',
    '@type': 'Product',
    name: annonce.titre,
    description: annonce.description.slice(0, 500),
    image: annonce.images.slice(0, 4).map((image) => image.url),
    url: `${SITE_URL}/annonces/${annonce.id}`,
    ...(annonce.prix && {
      offers: {
        '@type': 'Offer',
        price: annonce.prix,
        priceCurrency: 'XPF',
        availability: 'https://schema.org/InStock',
        areaServed: annonce.commune ? 'Nouvelle-Calédonie' : undefined,
        seller: { '@type': 'Person', name: annonce.user.prenom },
      },
    }),
  }
}

export function buildBreadcrumbSchema(items: { name: string; url: string }[]) {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: items.map((item, index) => ({
      '@type': 'ListItem',
      position: index + 1,
      name: item.name,
      item: item.url,
    })),
  }
}
