'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { Pool } = require('pg');
const express = require('express');

async function run() {
  const port = Number(process.env.KALICO_TEST_PG_PORT);
  assert.ok(Number.isInteger(port) && port > 0 && port <= 65535);
  const options = {
    host: '127.0.0.1', port, user: 'test', password: 'test', database: 'kalico_test',
    connectionTimeoutMillis: 5000, statement_timeout: 30000,
  };
  const admin = new Pool(options);
  const database = 'auctions_' + randomUUID().replace(/-/g, '');
  let pool;
  let server;
  let created = false;
  try {
    await admin.query('CREATE DATABASE ' + database + ' TEMPLATE template0');
    created = true;
    Object.assign(process.env, {
      DB_HOST: options.host, DB_PORT: String(port), DB_USER: options.user,
      DB_PASSWORD: options.password, DB_NAME: database, NODE_ENV: 'test',
      JWT_SECRET: randomUUID() + randomUUID(), REDIS_HOST: '', REDIS_URL: '', REDIS_REQUIRED: 'false',
    });
    const { runPendingMigrations } = require('../../scripts/runMigrations');
    const db = require('../../config/database');
    pool = db.pool;
    await db.withTransaction(client => runPendingMigrations(client));
    const auctions = require('../../services/auctionService');
    const app = express();
    app.use(express.json());
    app.use('/api/auctions', require('../../routes/auctions'));
    server = app.listen(0, '127.0.0.1');
    await require('node:events').once(server, 'listening');
    const url = 'http://127.0.0.1:' + server.address().port + '/api/auctions/';
    delete process.env.AUCTIONS_ENABLED;
    assert.equal((await fetch(url + '1')).status, 404);
    assert.equal((await fetch(url + '1/bid', { method: 'POST' })).status, 404);
    process.env.AUCTIONS_ENABLED = 'true';
    await pool.query(`
      INSERT INTO users (id,email,prenom,nom,email_verified) VALUES
      (1,'a@test.nc','A','A',true),(2,'b@test.nc','B','B',true),
      (3,'c@test.nc','C','C',true),(4,'d@test.nc','D','D',false);
    `);
    async function listing(terms = {}) {
      return db.withTransaction(async client => {
        const { rows: [l] } = await client.query(`
          INSERT INTO annonces (user_id,titre,description,category_id,prix)
          SELECT 1,'Vente test','Description',id,10000 FROM categories LIMIT 1 RETURNING id
        `);
        return (await auctions.create(client, l.id, { starting_price: 10000, duration_days: 3, ...terms })).id;
      });
    }
    const id = await listing({ reserve_price: 11000 });
    await assert.rejects(auctions.bid(id, 1, 10000), { status: 403 });
    await assert.rejects(auctions.bid(id, 4, 10000), { status: 403 });
    const attempts = await Promise.allSettled([auctions.bid(id, 2, 10000), auctions.bid(id, 3, 10000)]);
    assert.equal(attempts.filter(x => x.status === 'fulfilled').length, 1);
    assert.equal(attempts.find(x => x.status === 'rejected').reason.status, 409);
    const { rows: [linked] } = await pool.query('SELECT listing_id FROM auctions WHERE id=$1', [id]);
    await assert.rejects(db.withTransaction(client => auctions.cancelBeforeFirstBid(client, linked.listing_id)), { status: 409 });
    const first = attempts[0].status === 'fulfilled' ? 2 : 3;
    const other = first === 2 ? 3 : 2;
    const before = await auctions.detail(id);
    assert.equal(before.reserve, null);
    assert.equal(before.reserve_met, false);
    assert.equal(before.winner, null);
    assert.equal((await auctions.detail(id, 1)).reserve, 11000);
    const { rows: [deadline] } = await pool.query(
      "UPDATE auctions SET ends_at=NOW()+interval '20 seconds' WHERE id=$1 RETURNING ends_at", [id]);
    await auctions.bid(id, other, 11000);
    const extended = await auctions.detail(id);
    assert.equal(extended.ends_at - deadline.ends_at, 300000);
    assert.equal(extended.reserve_met, true);
    assert.deepEqual(extended.history.map(b => b.number), [2,1]);
    assert.equal(extended.history[0].bidder_id, undefined);
    await pool.query("UPDATE auctions SET ends_at=NOW()+interval '30 seconds' WHERE id=$1", [id]);
    const prior = await auctions.detail(id);
    await auctions.bid(id, first, 12000);
    assert.equal((await auctions.detail(id)).ends_at - prior.ends_at, 300000);
    assert.deepEqual((await auctions.detail(id)).history.map(b => b.number), [1,2,1]);
    const visible = await listing({ reserve_price: 20000, reserve_visible: true });
    await auctions.bid(visible, 2, 10000);
    assert.equal((await auctions.detail(visible)).reserve, 20000);
    const instant = await listing({ buy_now_price: 30000 });
    await auctions.bid(instant, 3, null, true);
    assert.equal((await auctions.detail(instant, 3)).won, true);
    await assert.rejects(auctions.bid(instant, 2, 31000), { status: 409 });
    const empty = await listing();
    await pool.query("UPDATE auctions SET ends_at=clock_timestamp() WHERE status='open'");
    assert.equal(await auctions.closeDue(), 3);
    assert.equal(await auctions.closeDue(), 0);
    assert.equal((await auctions.detail(empty)).status, 'unsold');
    assert.equal((await auctions.detail(visible)).status, 'reserve_unmet');
    await auctions.decide(visible, 1, 'accept');
    const sold = await auctions.detail(id, 1);
    assert.ok(sold.winner && sold.conversation_id);
    assert.equal((await auctions.detail(id)).conversation_id, null);
    assert.equal((await auctions.detail(id, first)).won, true);
    await assert.rejects(auctions.decide(id, 1, 'second'), { status: 409 });
    await pool.query("UPDATE auctions SET offered_at=NOW()-interval '49 hours' WHERE id=$1", [id]);
    await pool.query("INSERT INTO messages (conv_id,sender_id,content) VALUES ($1,$2,'Réponse')", [sold.conversation_id,first]);
    await assert.rejects(auctions.decide(id, 1, 'second'), { status: 409 });
    await pool.query("DELETE FROM messages WHERE conv_id=$1 AND sender_id=$2", [sold.conversation_id,first]);
    await auctions.decide(id, 1, 'second');
    assert.equal((await auctions.detail(id, other)).won, true);
    assert.equal((await auctions.detail(id, other)).current, 11000);
    await auctions.decide(empty, 1, 'relist');
    assert.ok((await pool.query('SELECT id FROM message_email_outbox WHERE notification_id IS NOT NULL')).rowCount);
    assert.equal((await pool.query("SELECT id FROM messages WHERE type='system'")).rowCount, 4);
    console.log('Enchères PostgreSQL : concurrence, réserve, prolongation, achat, clôture et deuxième offre OK');
  } finally {
    if (server) server.close();
    if (pool) await pool.end();
    if (created) await admin.query('DROP DATABASE ' + database);
    await admin.end();
  }
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
