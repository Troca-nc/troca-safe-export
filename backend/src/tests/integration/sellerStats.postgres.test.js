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
  const database = 'seller_stats_' + randomUUID().replace(/-/g, '');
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
    const { generateTokens } = require('../../config/jwt');
    const app = express();
    app.use(express.json());
    app.use('/api/auth', require('../../routes/auth'));
    app.use('/api/stats', require('../../routes/stats.route'));
    app.use('/api/users/notifications', require('../../routes/notifications.route'));
    server = app.listen(0, '127.0.0.1');
    await require('node:events').once(server, 'listening');
    const url = 'http://127.0.0.1:' + server.address().port + '/api/stats/seller';
    assert.equal((await fetch(url)).status, 401);
    await pool.query(`
      INSERT INTO users (id, email, prenom, nom) VALUES
        (1, 'a@test.nc', 'A', 'A'), (2, 'b@test.nc', 'B', 'B'), (3, 'c@test.nc', 'C', 'C');
      INSERT INTO avis (auteur_id, destinataire_id, note) VALUES (2, 1, 5), (3, 1, 1), (1, 2, 4);
    `);
    for (const [userId, expected] of [[1, [2, 3, 1, 1]], [2, [1, 4, 0, 0]], [3, [0, null, 0, 0]]]) {
      const sessionId = randomUUID();
      await pool.query("INSERT INTO auth_sessions (id, user_id, expires_at) VALUES ($1, $2, NOW() + INTERVAL '1 day')", [sessionId, userId]);
      const { accessToken } = generateTokens(userId, { sessionId });
      const response = await fetch(url, { headers: { Authorization: 'Bearer ' + accessToken } });
      assert.equal(response.status, 200);
      const { avis } = (await response.json()).data;
      assert.deepEqual([avis.total_avis, avis.note_moyenne, avis.cinq_etoiles, avis.une_etoile]
        .map(value => value === null ? null : Number(value)), expected);
    }
    console.log('GET /api/stats/seller : avis reçus, isolation et absence d’avis OK');
    const { issueSessionTokens, hashRefreshToken } = require('../../services/authSessionService');
    process.env.JWT_EXPIRES_IN = '1s';
    const session = await issueSessionTokens(1);
    process.env.JWT_EXPIRES_IN = '15m';
    const getStats = token => fetch(url, { headers: { Authorization: 'Bearer ' + token } });
    await new Promise(resolve => setTimeout(resolve, 1100));
    const expired = await getStats(session.accessToken);
    assert.equal(expired.status, 401);
    assert.equal((await expired.json()).code, 'TOKEN_EXPIRED');
    const refresh = await fetch(url.replace('/stats/seller', '/auth/refresh'), {
      method: 'POST',
      headers: {
        Origin: 'http://localhost:3000',
        'Content-Type': 'application/json',
        Cookie: 'kalico_refresh_token=' + session.refreshToken,
      },
      body: '{}',
    });
    assert.equal(refresh.status, 200);
    const cookie = refresh.headers.getSetCookie().find(value => value.includes('Path=/api/auth/refresh'));
    assert.match(cookie, /HttpOnly/i);
    assert.match(cookie, /SameSite=Strict/i);
    const newRefresh = cookie.split(';')[0].split('=')[1];
    assert.notEqual(newRefresh, session.refreshToken);
    const { rows } = await pool.query('SELECT token, used_at FROM refresh_tokens WHERE session_id = $1 ORDER BY id', [session.sessionId]);
    assert.deepEqual(rows.map(row => row.token), [session.refreshToken, newRefresh].map(hashRefreshToken));
    assert.ok(rows[0].used_at);
    assert.equal(rows[1].used_at, null);
    const { data } = await refresh.json();
    assert.equal(data.refresh_token, undefined);
    assert.equal((await getStats(data.access_token)).status, 200);
    console.log('JWT expiré : 401, rotation du cookie et accès restauré sur PostgreSQL');
    await pool.query("INSERT INTO notifications (user_id, type, title, body) VALUES (1, 'new_message', '⏰ Rappel', 'Test')");
    const notifications = await fetch(url.replace('/stats/seller', '/users/notifications'), {
      headers: { Authorization: 'Bearer ' + data.access_token },
    });
    assert.equal(notifications.status, 200);
    assert.equal((await notifications.json()).data[0].title, 'Rappel');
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
