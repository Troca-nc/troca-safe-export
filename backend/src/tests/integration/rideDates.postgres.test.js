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
    connectionTimeoutMillis: 60000, statement_timeout: 30000,
  };
  const admin = new Pool(options);
  const database = 'ride_dates_' + randomUUID().replace(/-/g, '');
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
    pool.options.connectionTimeoutMillis = 60000;
    await db.withTransaction(client => runPendingMigrations(client));
    const { generateTokens } = require('../../config/jwt');
    const app = express();
    app.use(express.json());
    app.use('/rides', require('../../routes/covoiturage.route'));
    app.use((error, req, res, next) => res.status(500).json({ error: error.message }));
    server = app.listen(0, '127.0.0.1');
    await require('node:events').once(server, 'listening');
    const sessionId = randomUUID();
    await pool.query("INSERT INTO users(id,email,prenom,nom) VALUES (1,'test@test.nc','A','B')");
    await pool.query("INSERT INTO auth_sessions(id,user_id,expires_at) VALUES ($1,1,NOW()+interval '1 day')", [sessionId]);
    const { accessToken } = generateTokens(1, { sessionId });
    const url = 'http://127.0.0.1:' + server.address().port + '/rides';
    const create = async fields => {
      const response = await fetch(url, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          departure: 'Nouméa', destination: 'Dumbéa', ride_time: '11:00', seats_total: 2,
          price_xpf: 100, description: 'Test de covoiturage', trust_score: 100, ...fields,
        }),
      });
      const result = await response.json();
      assert.equal(response.status, 201, JSON.stringify(result));
      return result.data.id;
    };
    const first = await create({ ride_date: '2030-05-01' });
    const second = await create({ ride_date: '2030-05-03T11:00:00Z', expires_at: '2030-05-06T11:00:00Z' });
    const series = await create({
      ride_date: '2030-05-10', recurrence_enabled: true, recurrence_type: 'daily',
      recurrence_count: 2, recurrence_until: '2030-05-12',
    });
    const { rows } = await pool.query(
      'SELECT expires_at FROM covoiturages WHERE id IN ($1,$2) OR recurrence_parent_id=$3 ORDER BY id',
      [first, second, series]
    );
    assert.deepEqual(rows.map(row => row.expires_at.toISOString()), [
      '2030-05-02T12:00:00.000Z', '2030-05-06T11:00:00.000Z',
      '2030-05-11T12:00:00.000Z', '2030-05-12T12:00:00.000Z',
    ]);
    console.log('Dates de covoiturage : expiration calculée, explicite et récurrence OK');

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
