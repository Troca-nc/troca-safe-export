CREATE TABLE auctions (
  id SERIAL PRIMARY KEY,
  listing_id INTEGER NOT NULL REFERENCES annonces(id) ON DELETE CASCADE,
  starting_price INTEGER NOT NULL CHECK (starting_price BETWEEN 1 AND 100000000),
  duration_days SMALLINT NOT NULL CHECK (duration_days IN (3, 5, 7)),
  reserve_price INTEGER CHECK (reserve_price BETWEEN starting_price AND 100000000),
  reserve_visible BOOLEAN NOT NULL DEFAULT FALSE,
  buy_now_price INTEGER CHECK (buy_now_price > COALESCE(reserve_price, starting_price) AND buy_now_price <= 100000000),
  starts_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  ends_at TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','sold','reserve_unmet','unsold','cancelled','relisted')),
  closed_at TIMESTAMPTZ,
  conversation_id INTEGER REFERENCES conversations(id) ON DELETE SET NULL,
  offered_at TIMESTAMPTZ,
  second_chance BOOLEAN NOT NULL DEFAULT FALSE,
  CHECK (ends_at > starts_at),
  CHECK ((status = 'open') = (closed_at IS NULL)),
  CHECK (NOT reserve_visible OR reserve_price IS NOT NULL)
);
CREATE UNIQUE INDEX auctions_one_open ON auctions(listing_id) WHERE status = 'open';
CREATE INDEX auctions_due ON auctions(ends_at, id) WHERE status = 'open';
CREATE INDEX auctions_listing ON auctions(listing_id, id DESC);

CREATE TABLE auction_bids (
  id SERIAL PRIMARY KEY,
  auction_id INTEGER NOT NULL REFERENCES auctions(id) ON DELETE CASCADE,
  bidder_id INTEGER NOT NULL REFERENCES users(id),
  amount INTEGER NOT NULL CHECK (amount > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  is_winner BOOLEAN NOT NULL DEFAULT FALSE,
  UNIQUE (auction_id, amount)
);
CREATE UNIQUE INDEX auction_bids_one_winner ON auction_bids(auction_id) WHERE is_winner;
CREATE INDEX auction_bids_by_bidder ON auction_bids(auction_id, bidder_id, id);

ALTER TABLE annonces ADD COLUMN auction_id INTEGER REFERENCES auctions(id) ON DELETE SET NULL;
ALTER TABLE message_email_outbox
  ALTER COLUMN message_id DROP NOT NULL,
  ALTER COLUMN conversation_id DROP NOT NULL,
  ADD COLUMN notification_id INTEGER UNIQUE REFERENCES notifications(id) ON DELETE CASCADE,
  ADD CONSTRAINT message_email_outbox_source CHECK (
    (notification_id IS NULL AND message_id IS NOT NULL AND conversation_id IS NOT NULL)
    OR (notification_id IS NOT NULL AND message_id IS NULL AND conversation_id IS NULL)
  );
