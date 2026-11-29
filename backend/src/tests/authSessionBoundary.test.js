'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { describe, it, makeReq, makeRes } = require('./helpers');
const { generateTokens, verifyAccessToken } = require('../config/jwt');
const { setRefreshCookie, clearRefreshCookies } = require('../config/authCookies');
const { prepareRefreshRateLimit } = require('../middleware/refreshSession');
const { verifyWebAuthOrigin } = require('../middleware/webAuthOrigin');

process.env.JWT_SECRET = 'test_jwt_secret_minimum_64_chars_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx';
process.env.BASE_URL = 'https://kalico.nc';
delete process.env.NATIVE_AUTH_ENABLED;

function source(relativePath) {
  return fs.readFileSync(path.join(__dirname, '..', relativePath), 'utf8');
}

describe('auth session Web boundary', () => {
  it('pose le refresh Web uniquement sur le chemin de refresh et expire le résidu racine', () => {
    const cookies = [];
    const res = {
      cookie(name, value, options) { cookies.push({ name, value, options }); return this; },
    };
    setRefreshCookie(res, 'secret-refresh');
    assert.strictEqual(cookies.length, 2);
    assert.strictEqual(cookies[0].options.path, '/');
    assert.strictEqual(cookies[0].options.maxAge, 0);
    assert.strictEqual(cookies[1].options.path, '/api/auth/refresh');
    assert.strictEqual(cookies[1].options.httpOnly, true);
    assert.strictEqual(cookies[1].options.sameSite, 'strict');
  });

  it('efface le cookie courant et tout résidu historique au logout', () => {
    const cookies = [];
    const res = { cookie(name, value, options) { cookies.push({ name, value, options }); return this; } };
    clearRefreshCookies(res);
    assert.deepStrictEqual(cookies.map((entry) => entry.options.path), ['/api/auth/refresh', '/']);
    assert.ok(cookies.every((entry) => entry.options.maxAge === 0));
  });

  it('accepte uniquement l’origine Web exacte pour refresh et logout', () => {
    let passed = false;
    const req = makeReq({
      headers: { origin: 'https://kalico.nc', 'sec-fetch-site': 'same-origin' },
      get(name) { return this.headers[String(name).toLowerCase()]; },
    });
    verifyWebAuthOrigin(req, makeRes(), () => { passed = true; });
    assert.strictEqual(passed, true);

    for (const headers of [{}, { origin: 'https://evil.invalid', 'sec-fetch-site': 'cross-site' }]) {
      const rejected = makeRes();
      verifyWebAuthOrigin(makeReq({ headers, get(name) { return this.headers[String(name).toLowerCase()]; } }), rejected, () => {
        throw new Error('Une origine non prouvée ne doit pas passer');
      });
      assert.strictEqual(rejected._code, 403);
      assert.strictEqual(rejected._payload.code, 'AUTH_ORIGIN_INVALID');
    }
  });

  it('dérive la clé du limiteur depuis le sid signé et rejette un sid forgé', () => {
    const sessionId = '123e4567-e89b-12d3-a456-426614174000';
    const valid = generateTokens(7, { sessionId }).refreshToken;
    const validReq = makeReq({ headers: { cookie: `kalico_refresh_token=${encodeURIComponent(valid)}` }, ip: '192.0.2.1' });
    prepareRefreshRateLimit(validReq, makeRes(), () => {});
    assert.strictEqual(validReq.refreshRateLimitKey, `session:${sessionId}`);

    const forgedReq = makeReq({ headers: { cookie: `kalico_refresh_token=${encodeURIComponent(`${valid}forged`)}` }, ip: '192.0.2.2' });
    prepareRefreshRateLimit(forgedReq, makeRes(), () => {});
    assert.match(forgedReq.refreshRateLimitKey, /^invalid:/);
  });

  it('retire refresh des limiteurs généraux et conserve un limiteur dédié', () => {
    const limiter = source('middleware/rateLimit.js');
    assert.match(limiter, /skip: isRefreshSessionPath/);
    assert.match(limiter, /req\.path === '\/refresh'/);
    assert.match(limiter, /req\.refreshRateLimitKey/);
  });

  it('ne sérialise jamais le refresh token dans une réponse Web', () => {
    const authRoute = source('routes/auth.js');
    const socialRoute = source('routes/auth.social.js');
    for (const routeSource of [authRoute, socialRoute]) {
      const responses = [...routeSource.matchAll(/res(?:\.status\([^)]*\))?\.json\((\{[\s\S]*?\})\);?/g)]
        .map((match) => match[1])
        .join('\n');
      assert.ok(!responses.includes('refresh_token:'));
    }
  });

  it('persiste une famille pour Google et Apple et propage les pannes de session', () => {
    const socialRoute = source('routes/auth.social.js');
    assert.match(socialRoute, /await issueSessionTokens\(user\.id/);
    assert.strictEqual((socialRoute.match(/await buildAuthResponse\(user\)/g) || []).length, 2);
    assert.strictEqual((socialRoute.match(/return sendPersistenceError\(res, err/g) || []).length, 2);
    assert.match(socialRoute, /err\.status \|\| 503/);
    assert.match(socialRoute, /AUTH_DEPENDENCY_UNAVAILABLE/);
  });

  it('révoque toutes les familles après changement ou reset du mot de passe', () => {
    const usersRoute = source('routes/users.js');
    const accountService = source('services/authAccountService.js');
    assert.match(usersRoute, /revokeAllUserSessionsWithClient\(client, req\.user\.id, 'password_change'\)/);
    assert.match(accountService, /revokeAllUserSessionsWithClient\(client, userId, 'password_reset'\)/);
  });

  it('clôt la migration additive après contrôle des familles', () => {
    const additiveMigration = fs.readFileSync(
      path.join(__dirname, '..', '..', '..', 'database', 'migrations', '20261125_auth_session_families.sql'),
      'utf8'
    );
    const cleanupMigration = fs.readFileSync(
      path.join(__dirname, '..', '..', '..', 'database', 'migrations', '20261129_enforce_auth_session_families.sql'),
      'utf8'
    );
    assert.match(additiveMigration, /CREATE TABLE IF NOT EXISTS auth_sessions/);
    assert.match(cleanupMigration, /WHERE session_id IS NULL/);
    assert.match(cleanupMigration, /DROP TRIGGER IF EXISTS trg_attach_legacy_refresh_token_session/);
    assert.match(cleanupMigration, /ALTER COLUMN session_id SET NOT NULL/);
    assert.match(cleanupMigration, /FOREIGN KEY \(session_id\)/);
    assert.match(cleanupMigration, /REFERENCES auth_sessions\(id\)/);
    assert.match(cleanupMigration, /VALIDATE CONSTRAINT refresh_tokens_session_id_fkey/);
  });

  it('classe un jeton du mauvais type comme JWT invalide', () => {
    const refreshToken = generateTokens(7, { sessionId: '123e4567-e89b-42d3-a456-426614174000' }).refreshToken;
    assert.throws(() => verifyAccessToken(refreshToken), (error) => error.name === 'JsonWebTokenError');
  });

  it('ignore tout refresh token envoyé dans le corps Web', () => {
    const req = makeReq({ body: { refresh_token: 'token-interdit' }, ip: '192.0.2.3' });
    prepareRefreshRateLimit(req, makeRes(), () => {});
    assert.strictEqual(req.refreshToken, '');
    assert.match(req.refreshRateLimitKey, /^invalid:/);
    assert.match(source('routes/auth.js'), /const refreshSchema = Joi\.object\(\{\}\)\.unknown\(false\)/);
  });

  it('garde le contrat natif non monté et désactivé par défaut', () => {
    assert.strictEqual(require('../config/nativeAuth').isNativeAuthEnabled(), false);
    const indexSource = source('index.js');
    assert.ok(!indexSource.includes('auth.native'));
  });
});
