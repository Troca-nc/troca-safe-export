'use strict';

const { query, withTransaction } = require('../config/database');
const { isAuctionsEnabled } = require('../config/features');

function check(valid, message, status = 409) {
  if (!valid) throw Object.assign(new Error(message), { status });
}

function step(amount) {
  return amount < 10000 ? 500 : amount <= 100000 ? 1000 : 5000;
}

async function create(client, listingId, terms) {
  const { rows: [auction] } = await client.query(
    `INSERT INTO auctions (listing_id, starting_price, duration_days, reserve_price,
       reserve_visible, buy_now_price, ends_at)
     VALUES ($1,$2,$3,$4,$5,$6,clock_timestamp() + $3::smallint * interval '24 hours')
     RETURNING id, ends_at`,
    [listingId, terms.starting_price, terms.duration_days, terms.reserve_price ?? null,
      !!terms.reserve_visible, terms.buy_now_price ?? null]
  );
  await client.query(
    `UPDATE annonces SET auction_id=$2, expires_at=$3, prix=$4, status='active',
       is_negotiable=false WHERE id=$1`, [listingId, auction.id, auction.ends_at, terms.starting_price]
  );
  return auction;
}

async function notify(client, auction, userId, title, amount) {
  const body = auction.titre + (amount ? ' : ' + amount.toLocaleString('fr-FR') + ' XPF' : '');
  await client.query(
    `WITH created AS (
       INSERT INTO notifications (user_id,type,title,body,href)
       VALUES ($1,'auction',$2,$3,$4) RETURNING id,user_id
     )
     INSERT INTO message_email_outbox (notification_id,recipient_user_id)
     SELECT id,user_id FROM created`, [userId, title, body, '/annonces/' + auction.listing_id]
  );
}

async function lock(client, id) {
  const { rows: [auction] } = await client.query(
    `SELECT a.*, l.user_id AS seller, l.titre, l.status AS listing_status
     FROM auctions a JOIN annonces l ON l.auction_id=a.id
     WHERE a.id=$1 AND l.deleted_at IS NULL FOR UPDATE OF a,l`, [id]
  );
  check(auction, 'Enchère introuvable.', 404);
  const { rows: [last] } = await client.query(
    'SELECT * FROM auction_bids WHERE auction_id=$1 ORDER BY amount DESC LIMIT 1', [id]
  );
  return { auction, last };
}

async function cancelBeforeFirstBid(client, listingId) {
  const { rows: [listing] } = await client.query(
    'SELECT auction_id FROM annonces WHERE id=$1 FOR UPDATE', [listingId]
  );
  if (!listing?.auction_id) return;
  const { rowCount } = await client.query(
    `UPDATE auctions SET status='cancelled', closed_at=clock_timestamp()
     WHERE id=$1 AND status='open' AND NOT EXISTS (
       SELECT 1 FROM auction_bids WHERE auction_id=$1
     )`, [listing.auction_id]
  );
  check(rowCount, 'Cette vente ne peut plus être annulée. Contactez le support.');
}

async function sell(client, a, winner, second = false) {
  const { rows: [conversation] } = await client.query(
    `INSERT INTO conversations (annonce_id,buyer_id,seller_id)
     VALUES ($1,$2,$3) ON CONFLICT (annonce_id,buyer_id)
     DO UPDATE SET updated_at=clock_timestamp(), status='active' RETURNING id`,
    [a.listing_id, winner.bidder_id, a.seller]
  );
  await client.query('UPDATE auction_bids SET is_winner=false WHERE auction_id=$1 AND is_winner', [a.id]);
  await client.query('UPDATE auction_bids SET is_winner=true WHERE id=$1', [winner.id]);
  await client.query(
    `UPDATE auctions SET status='sold', closed_at=COALESCE(closed_at,clock_timestamp()),
       offered_at=clock_timestamp(),conversation_id=$2,second_chance=$3 WHERE id=$1`,
    [a.id, conversation.id, second]
  );
  await client.query("UPDATE annonces SET status='sold', prix=$2 WHERE id=$1", [a.listing_id, winner.amount]);
  await client.query(
    `INSERT INTO messages (conv_id,sender_id,type,content) VALUES ($1,$2,'system',$3)`,
    [conversation.id, a.seller, 'Vous avez remporté l’enchère à ' + winner.amount +
      ' XPF. Convenez ici du paiement et de la remise.']
  );
  await notify(client, a, a.seller, 'Votre enchère est terminée', winner.amount);
  await notify(client, a, winner.bidder_id, 'Vous avez remporté l’enchère', winner.amount);
}

async function bid(id, userId, amount, buy = false) {
  return withTransaction(async client => {
    const { auction: a, last } = await lock(client, id);
    check(a.status === 'open' && a.listing_status === 'active', 'Cette vente est terminée.');
    check(a.seller !== userId, 'Vous ne pouvez pas enchérir sur votre annonce.', 403);
    const { rowCount } = await client.query(
      'SELECT id FROM users WHERE id=$1 AND email_verified AND NOT is_pro AND deleted_at IS NULL', [userId]
    );
    check(rowCount, 'Un compte particulier avec une adresse e-mail vérifiée est requis.', 403);
    const minimum = last ? last.amount + step(last.amount) : a.starting_price;
    if (buy) {
      check(a.buy_now_price && (!last || last.amount < a.buy_now_price), 'Achat immédiat indisponible.');
      amount = a.buy_now_price;
    } else {
      check(Number.isInteger(amount) && amount >= minimum && amount <= 100000000,
        'Enchère minimale : ' + minimum + ' XPF.');
      check(!a.buy_now_price || amount < a.buy_now_price, 'Utilisez l’achat immédiat.');
    }
    const { rows: [updated] } = await client.query(
      `WITH instant AS (SELECT clock_timestamp() AS t)
       UPDATE auctions SET ends_at=CASE WHEN $2 THEN t
         WHEN ends_at <= t + interval '5 minutes' THEN ends_at + interval '5 minutes'
         ELSE ends_at END
       FROM instant WHERE id=$1 AND ends_at>t RETURNING ends_at,t`, [id, buy]
    );
    check(updated, 'Cette vente est terminée.');
    const { rows: [placed] } = await client.query(
      'INSERT INTO auction_bids (auction_id,bidder_id,amount,created_at) VALUES ($1,$2,$3,$4) RETURNING *',
      [id, userId, amount, updated.t]
    );
    await client.query('UPDATE annonces SET prix=$2, expires_at=$3 WHERE id=$1',
      [a.listing_id, amount, updated.ends_at]);
    if (last && last.bidder_id !== userId) {
      await notify(client, a, last.bidder_id, 'Votre enchère a été dépassée', amount);
    }
    if (buy) await sell(client, a, placed);
    else await notify(client, a, a.seller, 'Nouvelle enchère', amount);
  });
}

async function closeDue() {
  if (!isAuctionsEnabled()) return 0;
  let count = 0;
  while (count < 100) {
    const closed = await withTransaction(async client => {
      const { rows: [due] } = await client.query(
        `SELECT a.id FROM auctions a JOIN annonces l ON l.auction_id=a.id
         WHERE a.status='open' AND a.ends_at<=clock_timestamp()
           AND l.status='active' AND l.deleted_at IS NULL
         ORDER BY a.ends_at,a.id LIMIT 1 FOR UPDATE OF a,l SKIP LOCKED`
      );
      if (!due) return false;
      const { auction: a, last } = await lock(client, due.id);
      if (last && last.amount >= (a.reserve_price || 0)) await sell(client, a, last);
      else {
        await client.query('UPDATE auctions SET status=$2,closed_at=clock_timestamp() WHERE id=$1',
          [a.id, last ? 'reserve_unmet' : 'unsold']);
        await client.query("UPDATE annonces SET status='expired' WHERE id=$1", [a.listing_id]);
        await notify(client, a, a.seller, last ? 'Prix de réserve non atteint' : 'Enchère sans offre', last?.amount);
      }
      return true;
    });
    if (!closed) break;
    count++;
  }
  return count;
}

async function followUp(client, a) {
  const { rows: [row] } = await client.query(
    `SELECT w.bidder_id,w.amount,u.prenom,LEFT(u.nom,1) AS initial,com.name AS commune,
       a.offered_at + interval '48 hours' <= clock_timestamp() AND NOT EXISTS (
         SELECT 1 FROM messages WHERE conv_id=a.conversation_id AND sender_id=w.bidder_id
         AND created_at>=a.offered_at AND type<>'system'
       ) AS unanswered,
       (SELECT id FROM auction_bids WHERE auction_id=a.id AND bidder_id<>w.bidder_id
        ORDER BY amount DESC LIMIT 1) AS runner_up
     FROM auctions a JOIN auction_bids w ON w.auction_id=a.id AND w.is_winner
     JOIN users u ON u.id=w.bidder_id LEFT JOIN communes com ON com.id=u.commune_id
     WHERE a.id=$1`, [a.id]
  );
  return row;
}

async function decide(id, userId, action) {
  return withTransaction(async client => {
    const { auction: a, last } = await lock(client, id);
    check(userId === a.seller, 'Action réservée au vendeur.', 403);
    const winner = a.status === 'sold' ? await followUp(client, a) : null;
    check(['unsold','reserve_unmet'].includes(a.status) || winner?.unanswered, 'Action indisponible.');
    if (action === 'accept' && a.status === 'reserve_unmet') return sell(client, a, last);
    if (action === 'second' && winner?.runner_up && !a.second_chance) {
      const { rows: [next] } = await client.query('SELECT * FROM auction_bids WHERE id=$1', [winner.runner_up]);
      return sell(client, a, next, true);
    }
    if (action === 'report' && winner) {
      await client.query(
        `INSERT INTO signalements (annonce_id,reporter_id,reason,comment)
         VALUES ($1,$2,'autre',$3) ON CONFLICT (annonce_id,reporter_id)
         DO UPDATE SET comment=EXCLUDED.comment,status='pending'`,
        [a.listing_id, userId, 'Enchère ' + id + ', absence de réponse du compte ' + winner.bidder_id]
      );
      return;
    }
    check(action === 'relist', 'Action indisponible.');
    await client.query("UPDATE auctions SET status='relisted' WHERE id=$1", [id]);
    return create(client, a.listing_id, a);
  });
}

async function detail(id, userId) {
  const { rows: [a] } = await query(
    `SELECT a.*,l.user_id AS seller,l.status AS listing_status,a.ends_at>clock_timestamp() AS running
     FROM auctions a JOIN annonces l ON l.auction_id=a.id
     WHERE a.id=$1 AND l.deleted_at IS NULL AND (l.status IN ('active','sold','expired') OR l.user_id=$2)`,
    [id, userId ?? null]
  );
  check(a, 'Enchère introuvable.', 404);
  const seller = a.seller === userId;
  const { rows: history } = await query(
    `SELECT amount,created_at, dense_rank() OVER (ORDER BY first_bid)::int AS number
     FROM (SELECT amount,created_at,min(id) OVER (PARTITION BY bidder_id) AS first_bid
           FROM auction_bids WHERE auction_id=$1) bids ORDER BY amount DESC`, [id]
  );
  const current = history[0]?.amount ?? a.starting_price;
  const winner = a.status === 'sold' ? await followUp({ query }, a) : null;
  const participant = seller || winner?.bidder_id === userId;
  return {
    status: a.status, seller, current: winner?.amount ?? current, history, ends_at: a.ends_at, closed_at: a.closed_at,
    running: a.running && a.status === 'open' && a.listing_status === 'active',
    minimum: history.length ? current + step(current) : current, step: step(current),
    reserve: seller || a.reserve_visible ? a.reserve_price : null,
    reserve_met: a.reserve_price ? Boolean(history.length && current >= a.reserve_price) : null,
    buy_now: a.status === 'open' ? a.buy_now_price : null,
    won: Boolean(winner && winner.bidder_id === userId),
    conversation_id: participant ? a.conversation_id : null,
    winner: seller && winner ? { name: winner.prenom + ' ' + winner.initial + '.', commune: winner.commune } : null,
    unanswered: Boolean(seller && winner?.unanswered),
    second: Boolean(seller && winner?.unanswered && winner.runner_up && !a.second_chance),
  };
}

module.exports = { create, cancelBeforeFirstBid, bid, decide, detail, closeDue, step };
