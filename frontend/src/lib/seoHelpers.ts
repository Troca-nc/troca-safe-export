import type { Metadata } from 'next'
import {
  CATEGORIES_SEO,
  DEFAULT_OG_IMAGE,
  SITE_LOCALE,
  SITE_NAME,
  SITE_TWITTER,
  SITE_URL,
} from '@/types/seo.types'

function truncate(value: string, max: number): string {
  if (value.length <= max) return value
  return `${value.slice(0, max - 1).trimEnd()}…`
}

function formatXPF(price: number): string {
  return `${price.toLocaleString('fr-FR')} XPF`
}

export function generateHomeMetadata(): Metadata {
  const title = 'Kalico - Petites annonces Nouvelle-Calédonie'
  const description =
    'Achetez, vendez, échangez et troquez en Nouvelle-Calédonie. La première plateforme d’annonces 100% calédonienne.'

  return {
    title,
    description,
    keywords: ['annonces', 'petites annonces', 'Nouvelle-Calédonie', 'Nouméa', 'vente', 'achat', 'NC', 'kalico'],
    alternates: { canonical: SITE_URL },
    openGraph: {
      title,
      description,
      url: SITE_URL,
      siteName: SITE_NAME,
      locale: SITE_LOCALE,
      type: 'website',
      images: [{ url: DEFAULT_OG_IMAGE, width: 1200, height: 630, alt: 'Kalico - Petites annonces NC' }],
    },
    twitter: {
      card: 'summary_large_image',
      title,
      description,
      images: [DEFAULT_OG_IMAGE],
      site: SITE_TWITTER,
    },
  }
}

export function generateCategoryMetadata(
  slug: string,
  nb_annonces: number,
  commune?: string,
): Metadata {
  const category = CATEGORIES_SEO[slug]
  const label = category?.label ?? slug
  const location = commune ? ` à ${commune}` : ' en Nouvelle-Calédonie'
  const title = `${label}${location} - ${nb_annonces} annonces | Kalico`
  const description = truncate(
    `${nb_annonces} annonces de ${label.toLowerCase()}${location}. ${category?.description ?? ''} Kalico, la plateforme de petites annonces NC.`,
    160,
  )
  const url = `${SITE_URL}/annonces/categorie/${slug}${commune ? `?commune=${encodeURIComponent(commune)}` : ''}`

  return {
    title,
    description,
    keywords: [label, 'annonces', 'Nouvelle-Calédonie', slug, commune ?? 'NC', 'Kalico'].filter(Boolean),
    alternates: { canonical: url },
    openGraph: {
      title,
      description,
      url,
      siteName: SITE_NAME,
      locale: SITE_LOCALE,
      type: 'website',
      images: [{ url: DEFAULT_OG_IMAGE, width: 1200, height: 630, alt: title }],
    },
    twitter: { card: 'summary', title, description, site: SITE_TWITTER },
  }
}

interface AnnonceMetaInput {
  id: number
  titre: string
  description: string
  prix: number | null
  categorie: string
  commune: string | null
  images: { url: string; thumbnail_url: string }[]
  user: { prenom: string; verifie: boolean }
  created_at: string
  updated_at: string
}

export function generateAnnonceMetadata(annonce: AnnonceMetaInput): Metadata {
  const price = annonce.prix ? ` - ${formatXPF(annonce.prix)}` : ''
  const location = annonce.commune ? ` à ${annonce.commune}` : ' en NC'
  const category = CATEGORIES_SEO[annonce.categorie]
  const title = truncate(`${annonce.titre}${price}${location} | Kalico`, 60)
  const description = truncate(
    annonce.description.replace(/\n+/g, ' ').trim() ||
      `${annonce.titre} en vente${location}. ${category?.description ?? ''}`,
    155,
  )
  const url = `${SITE_URL}/annonces/${annonce.id}`
  const image = annonce.images[0]?.url ?? DEFAULT_OG_IMAGE

  const schemaProduct = annonce.prix
    ? {
        '@context': 'https://schema.org',
        '@type': 'Product',
        name: annonce.titre,
        description,
        image: annonce.images.map((item) => item.url),
        url,
        offers: {
          '@type': 'Offer',
          price: annonce.prix,
          priceCurrency: 'XPF',
          availability: 'https://schema.org/InStock',
          seller: { '@type': 'Person', name: annonce.user.prenom },
        },
      }
    : null

  const schemaBreadcrumb = {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'Accueil', item: SITE_URL },
      {
        '@type': 'ListItem',
        position: 2,
        name: category?.label ?? annonce.categorie,
        item: `${SITE_URL}/annonces/categorie/${annonce.categorie}`,
      },
      { '@type': 'ListItem', position: 3, name: annonce.titre, item: url },
    ],
  }

  return {
    title,
    description,
    keywords: [
      annonce.titre,
      category?.label ?? annonce.categorie,
      annonce.commune ?? 'NC',
      'Nouvelle-Calédonie',
      'Kalico',
      annonce.prix ? formatXPF(annonce.prix) : null,
    ].filter(Boolean) as string[],
    alternates: { canonical: url },
    openGraph: {
      title,
      description,
      url,
      siteName: SITE_NAME,
      locale: SITE_LOCALE,
      type: 'article',
      publishedTime: annonce.created_at,
      modifiedTime: annonce.updated_at,
      images:
        annonce.images.length > 0
          ? annonce.images.slice(0, 4).map((item) => ({
              url: item.url,
              width: 1280,
              height: 960,
              alt: annonce.titre,
            }))
          : [{ url: DEFAULT_OG_IMAGE, width: 1200, height: 630, alt: title }],
    },
    twitter: {
      card: 'summary_large_image',
      title,
      description,
      images: [image],
      site: SITE_TWITTER,
    },
    other: {
      'schema:product': schemaProduct ? JSON.stringify(schemaProduct) : '',
      'schema:breadcrumb': JSON.stringify(schemaBreadcrumb),
    },
  }
}

export function generateProfilMetadata(
  user: { prenom: string; nom: string; nb_annonces: number; commune?: string; imageUrl?: string },
  profileUrl: string = `${SITE_URL}/profil`,
): Metadata {
  const name = `${user.prenom} ${user.nom}`
  const title = `${name} - ${user.nb_annonces} annonce${user.nb_annonces > 1 ? 's' : ''} sur Kalico`
  const description = `Consultez les ${user.nb_annonces} annonce${user.nb_annonces > 1 ? 's' : ''} de ${name}${user.commune ? ` à ${user.commune}` : ''} sur Kalico, la plateforme de petites annonces NC.`
  const image = user.imageUrl || DEFAULT_OG_IMAGE

  return {
    title,
    description,
    robots: { index: true, follow: true, 'max-snippet': 80 },
    openGraph: {
      title,
      description,
      url: profileUrl,
      siteName: SITE_NAME,
      locale: SITE_LOCALE,
      type: 'profile',
      images: [{ url: image, width: 1200, height: 630, alt: title }],
    },
    twitter: {
      card: 'summary_large_image',
      title,
      description,
      images: [image],
      site: SITE_TWITTER,
    },
  }
}

export function generateNoindexMetadata(title: string): Metadata {
  return {
    title: `${title} | Kalico`,
    robots: { index: false, follow: false },
  }
}
