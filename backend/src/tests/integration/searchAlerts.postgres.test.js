'use strict';

// Disposable PostgreSQL test. SMTP, push and in-app notification calls are synthetic.
const assert = require('assert');
const Module = require('module');
const { randomUUID } = require('crypto');
const { Pool } = require('pg');

async function run() {
  const port = Number(process.env.KALICO_TEST_PG_PORT);
  assert.ok(Number.isInteger(port) && port > 0 && port <= 65535, 'Explicit KALICO_TEST_PG_PORT required');

  const schema = `search_alerts_test_${randomUUID().replace(/-/g, '')}`;
  const connection = {
    host: '127.0.0.1', port, user: 'test', password: 'test', database: 'kalico_test',
    connectionTimeoutMillis: 5000, statement_timeout: 10000,
  };
  const admin = new Pool(connection);
  let pool;

  try {
    assert.strictEqual((await admin.query('SELECT current_database() AS name')).rows[0].name, 'kalico_test');
    await admin.query(`CREATE SCHEMA ${schema}`);
    pool = new Pool({ ...connection, max: 4, options: `-c search_path=${schema}` });
    await pool.query(`
      CREATE TABLE users (
        id integer PRIMARY KEY,
        email text NOT NULL,
        prenom text NOT NULL,
        deleted_at timestamptz
      );
      CREATE TABLE communes (
        id integer PRIMARY KEY,
        name text NOT NULL
      );
      CREATE TABLE annonces (
        id integer PRIMARY KEY,
        user_id integer NOT NULL REFERENCES users(id),
        category_id integer,
        commune_id integer REFERENCES communes(id),
        titre text NOT NULL,
        description text NOT NULL,
        prix integer,
        condition text,
        contre_quoi text,
        status text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT NOW()
      );
      CREATE TABLE search_alerts (
        id integer PRIMARY KEY,
        user_id integer NOT NULL REFERENCES users(id),
        label text NOT NULL,
        filters jsonb NOT NULL,
        frequency text NOT NULL,
        status text NOT NULL,
        nb_results integer NOT NULL DEFAULT 0,
        last_sent_at timestamptz,
        unsubscribe_token text NOT NULL,
        updated_at timestamptz NOT NULL DEFAULT NOW()
      );
      CREATE TABLE alert_sent_log (
        id serial PRIMARY KEY,
        alert_id integer NOT NULL REFERENCES search_alerts(id),
        annonce_id integer NOT NULL REFERENCES annonces(id),
        sent_at timestamptz NOT NULL DEFAULT NOW(),
        UNIQUE (alert_id, annonce_id)
      );
    `);
    await pool.query(`
      INSERT INTO users (id, email, prenom) VALUES
        (1, 'seller@example.invalid', 'Vendeur'),
        (2, 'immediate@example.invalid', 'Immédiat'),
        (3, 'daily@example.invalid', 'Quotidien'),
        (4, 'weekly@example.invalid', 'Hebdomadaire'),
        (5, 'smtp-failure@example.invalid', 'Échec');
      INSERT INTO communes (id, name) VALUES (1, 'Nouméa');
      INSERT INTO search_alerts (id, user_id, label, filters, frequency, status, unsubscribe_token) VALUES
        (10, 2, 'Vélo immédiat', '{"q":"vélo","prix_min":10000,"prix_max":30000}', 'immediate', 'active', 'token-10'),
        (11, 3, 'Kayak quotidien', '{"q":"kayak","price_min":40000,"price_max":60000}', 'daily', 'active', 'token-11'),
        (12, 4, 'Planche hebdomadaire', '{"q":"planche","prix_min":20000,"prix_max":35000}', 'weekly', 'active', 'token-12'),
        (13, 5, 'Vélo SMTP', '{"q":"vélo","prix_max":30000}', 'immediate', 'active', 'token-13');
      INSERT INTO annonces (id, user_id, category_id, commune_id, titre, description, prix, condition, status) VALUES
        (100, 1, 1, 1, 'Vélo urbain', 'Vélo prêt à rouler', 25000, 'good', 'active'),
        (101, 1, 1, 1, 'Kayak double', 'Kayak de mer', 50000, 'good', 'active'),
        (102, 1, 1, 1, 'Planche de surf', 'Planche polyvalente', 30000, 'good', 'active');
    `);

    const sent = [];
    const database = { query: (sql, params) => pool.query(sql, params) };
    const emailService = new Proxy({
      async sendAlertEmail(to, prenom, alert, annonces) {
        if (to === 'smtp-failure@example.invalid') throw new Error('Synthetic SMTP failure');
        sent.push({ to, annonceIds: annonces.map(annonce => annonce.id) });
        return { accepted: [to] };
      },
      async sendMail() { return { accepted: ['synthetic@example.invalid'] }; },
    }, { get: (target, property) => target[property] || (async () => null) });
    const notificationService = new Proxy({}, { get: () => async () => null });
    const pushService = new Proxy({}, { get: () => async () => null });
    const preferencesService = { ensureNotificationPreferences: async () => ({ push_search_alert: false }) };

    const originalLoad = Module._load;
    Module._load = function load(request, parent, isMain) {
      if (request.includes('config/database')) return database;
      if (request.includes('services/emailService')) return emailService;
      if (request.includes('services/notificationService')) return notificationService;
      if (request.includes('services/pushService')) return pushService;
      if (request.includes('services/notificationPreferencesService')) return preferencesService;
      return originalLoad.call(this, request, parent, isMain);
    };

    let scheduler;
    try {
      scheduler = require('../../jobs/scheduler');
    } finally {
      Module._load = originalLoad;
    }

    await scheduler.matchImmediateAlerts({
      id: 100, user_id: 1, category_id: 1, commune_id: 1,
      titre: 'Vélo urbain', prix: 25000, condition: 'good', contre_quoi: null,
    });
    await scheduler.runAlertJob('daily');
    await scheduler.runAlertJob('weekly');

    assert.deepStrictEqual(sent.map(item => item.to).sort(), [
      'daily@example.invalid',
      'immediate@example.invalid',
      'weekly@example.invalid',
    ]);

    const states = (await pool.query(`
      SELECT id, nb_results, last_sent_at IS NOT NULL AS notified
      FROM search_alerts
      ORDER BY id
    `)).rows;
    assert.deepStrictEqual(states.map(row => ({
      id: row.id, nb_results: row.nb_results, notified: row.notified,
    })), [
      { id: 10, nb_results: 1, notified: true },
      { id: 11, nb_results: 1, notified: true },
      { id: 12, nb_results: 1, notified: true },
      { id: 13, nb_results: 0, notified: false },
    ]);

    const logs = (await pool.query('SELECT alert_id, annonce_id FROM alert_sent_log ORDER BY alert_id')).rows;
    assert.deepStrictEqual(logs, [
      { alert_id: 10, annonce_id: 100 },
      { alert_id: 11, annonce_id: 101 },
      { alert_id: 12, annonce_id: 102 },
    ]);
    console.log('  ✓ PostgreSQL search alerts: immediate, daily, weekly and SMTP failure semantics');
  } finally {
    if (pool) await pool.end().catch(() => {});
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`).catch(() => {});
    await admin.end().catch(() => {});
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
