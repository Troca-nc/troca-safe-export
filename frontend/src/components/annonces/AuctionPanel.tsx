'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { api } from '@/lib/api'
import { loginHref } from '@/lib/authRedirect'
import { useAuthStore } from '@/store/authStore'

const money = (amount: number) => amount.toLocaleString('fr-FR') + ' XPF'
const localDate = new Intl.DateTimeFormat('fr-FR', {
  timeZone: 'Pacific/Noumea', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
})
const primary = 'min-h-11 rounded-control bg-accent px-4 text-label font-semibold text-ink-deep disabled:opacity-60'
const secondary = 'min-h-11 rounded-control border border-ink px-4 text-label font-semibold text-ink disabled:opacity-60'

export function AuctionClock({ endsAt }: { endsAt: string }) {
  const [now, setNow] = useState<number | null>(null)
  useEffect(() => {
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [])
  const end = Date.parse(endsAt)
  if (!now) return <span>Fin le {localDate.format(end)}</span>
  if (end <= now) return <span>Enchère terminée</span>
  const minutes = Math.ceil((end - now) / 60000)
  const pad = (value: number) => String(value).padStart(2, '0')
  return <span title={localDate.format(end)}>Se termine dans {Math.floor(minutes / 1440)} j {pad(Math.floor(minutes / 60) % 24)} h {pad(minutes % 60)} min</span>
}

type Auction = {
  status: string
  running: boolean
  seller: boolean
  won: boolean
  ends_at: string
  closed_at: string | null
  current: number
  minimum: number
  step: number
  reserve: number | null
  reserve_met: boolean | null
  buy_now: number | null
  history: { amount: number; created_at: string; number: number }[]
  conversation_id: number | null
  winner: { name: string; commune: string | null } | null
  unanswered: boolean
  second: boolean
}

export default function AuctionPanel({ id }: { id: number }) {
  const user = useAuthStore(state => state.user)
  const [sale, setSale] = useState<Auction>()
  const [amount, setAmount] = useState('')
  const [all, setAll] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const path = '/auctions/' + id

  useEffect(() => {
    let active = true
    async function load() {
      try {
        const result = await api.get(path)
        if (active) setSale(result.data.data)
      } catch {
        if (active) setMessage('Impossible de charger l’enchère. Actualisez la page.')
      }
    }
    void load()
    const timer = window.setInterval(load, 15000)
    return () => {
      active = false
      window.clearInterval(timer)
    }
  }, [path, user?.id])

  async function submit(action: string) {
    if (busy) return
    setBusy(true)
    setMessage('')
    try {
      const result = await api.post(path + '/' + action, action === 'bid' ? { amount: Number(amount) } : {})
      if (action === 'relist') {
        window.location.reload()
        return
      }
      setSale(result.data.data)
      setAmount('')
      setConfirmation('')
      setMessage(action === 'report' ? 'Signalement envoyé.' : 'Votre demande a été enregistrée.')
    } catch (error) {
      const response = error as { response?: { data?: { error?: string } } }
      setMessage(response.response?.data?.error || 'La demande a échoué. Vérifiez l’enchère avant de réessayer.')
    } finally {
      setBusy(false)
    }
  }

  if (!sale) return <p role="status">{message || 'Chargement de l’enchère…'}</p>
  const closed = sale.status !== 'open'
  const count = sale.history.length
  return (
    <section className="space-y-4 text-body text-ink">
      <div className="space-y-4 rounded-card border border-warm-border bg-cream-surface p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="rounded-pill bg-ink px-3 py-1 text-caption font-semibold text-cream">Vente aux enchères</span>
          {closed ? <span>Terminée le {localDate.format(Date.parse(sale.closed_at!))}</span> : <AuctionClock endsAt={sale.ends_at} />}
        </div>
        {closed && sale.seller && <h2 className="font-display text-h2">Votre enchère est terminée</h2>}
        {sale.won && <h2 className="font-display text-h2">Vous avez remporté l’enchère</h2>}
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <p className="text-body-sm">{closed ? 'Meilleure enchère' : count ? 'Enchère actuelle' : 'Prix de départ'}</p>
            <p className="font-display text-price-lg">{money(sale.current)}</p>
          </div>
          <span>{count} enchère{count > 1 ? 's' : ''}</span>
        </div>
        {sale.reserve_met !== null && <p className="rounded-control bg-info-soft p-2 text-info-text">
          Prix de réserve {sale.reserve_met ? 'atteint' : 'non atteint'}{sale.reserve && ' · ' + money(sale.reserve)}
        </p>}
        {sale.running && !sale.seller && !user && <Link className="inline-flex min-h-11 items-center underline" href={loginHref()}>Connectez-vous pour enchérir</Link>}
        {sale.running && !sale.seller && user?.is_pro && <p>Les enchères sont réservées aux particuliers.</p>}
        {sale.running && !sale.seller && user && !user.is_pro && (
          <form className="space-y-2" onSubmit={event => { event.preventDefault(); void submit('bid') }}>
            <label htmlFor="bid-amount" className="text-label font-semibold">Votre enchère</label>
            <div className="flex gap-2">
              <input id="bid-amount" type="number" required min={sale.minimum} max={sale.buy_now ? sale.buy_now - 1 : 100000000}
                value={amount} placeholder={String(sale.minimum)} onChange={event => setAmount(event.target.value)}
                className="min-h-11 min-w-0 flex-1 rounded-control border border-warm-border bg-cream px-3" />
              <button className={primary} disabled={busy || Boolean(sale.buy_now && sale.minimum >= sale.buy_now)}>Enchérir</button>
            </div>
            <p className="text-body-sm">Minimum {money(sale.minimum)} (pas de {money(sale.step)})</p>
          </form>
        )}
        {sale.running && sale.buy_now && <div className="flex flex-wrap items-center justify-between gap-3 border-t border-warm-border pt-4">
          <div>Achat immédiat<p className="text-price">{money(sale.buy_now)}</p></div>
          {user && !user.is_pro && !sale.seller && <button className={secondary} disabled={busy}
            onClick={() => confirmation === 'buy' ? void submit('buy') : setConfirmation('buy')}>
            {confirmation === 'buy' ? 'Confirmer l’achat' : 'Acheter maintenant'}
          </button>}
        </div>}
        {sale.winner && <p className="rounded-control bg-info-soft p-3 text-info-text">{sale.winner.name} · Compte vérifié {sale.winner.commune}</p>}
        {sale.conversation_id && <>
          <Link className={primary + ' flex items-center justify-center'} href={'/messages/' + sale.conversation_id}>Ouvrir la conversation</Link>
          <p>Convenez ensemble du paiement et de la remise dans la messagerie.</p>
        </>}
        {sale.seller && sale.status === 'reserve_unmet' && <>
          <p>La meilleure enchère est sous votre prix de réserve. Vous n’êtes pas obligé de vendre.</p>
          <button className={primary + ' w-full'} disabled={busy} onClick={() => void submit('accept')}>Vendre quand même à {money(sale.current)}</button>
        </>}
        {sale.unanswered && <>
          <h3 className="text-label font-semibold">Pas de réponse sous 48 heures ?</h3>
          {sale.second && <button className={secondary + ' w-full'} disabled={busy} onClick={() => void submit('second')}>Proposer au deuxième enchérisseur</button>}
          <button className="min-h-11 text-info-text underline" disabled={busy} onClick={() => void submit('report')}>Signaler un enchérisseur qui ne donne pas suite</button>
        </>}
        {sale.seller && (sale.unanswered || ['reserve_unmet', 'unsold'].includes(sale.status)) &&
          <button className={secondary + ' w-full'} disabled={busy} onClick={() => void submit('relist')}>Remettre en vente</button>}
        {message && <p role="status">{message}</p>}
      </div>
      {!closed && <p className="text-body-sm">Une enchère placée dans les 5 dernières minutes prolonge la vente de 5 minutes. Seuls les comptes avec une adresse e-mail vérifiée peuvent enchérir.</p>}
      {count > 0 && <>
        <h2 className="text-label font-semibold">Historique</h2>
        <ul>{sale.history.slice(0, all ? count : 3).map(bid => (
          <li key={bid.amount} className="flex flex-wrap justify-between gap-2 border-b border-warm-border py-3 text-body-sm">
            <span>Enchérisseur {bid.number}</span><span>{money(bid.amount)}</span>
            <time dateTime={bid.created_at}>{localDate.format(Date.parse(bid.created_at))}</time>
          </li>
        ))}</ul>
        {count > 3 && <button className="min-h-11 text-info-text underline" onClick={() => setAll(!all)}>{all ? 'Réduire l’historique' : 'Voir les ' + count + ' enchères'}</button>}
      </>}
    </section>
  )
}
