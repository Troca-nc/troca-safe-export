'use strict';

// ============================================================
//  Tests — Config JWT
// ============================================================

const assert = require('assert');
const { describe, it } = require('./helpers');
const { generateTokens, verifyAccessToken, verifyRefreshToken } = require('../config/jwt');

process.env.JWT_SECRET = 'test_jwt_secret_minimum_64_chars_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx';
const SESSION_ID = '123e4567-e89b-42d3-a456-426614174000';

describe('JWT — generateTokens', () => {
  it('génère un accessToken et un refreshToken', () => {
    const { accessToken, refreshToken, refreshExpiresAt } = generateTokens(42, { sessionId: SESSION_ID });
    assert.ok(typeof accessToken === 'string' && accessToken.length > 20);
    assert.ok(typeof refreshToken === 'string' && refreshToken.length > 20);
    assert.ok(refreshExpiresAt instanceof Date);
  });

  it('les deux tokens sont différents', () => {
    const { accessToken, refreshToken } = generateTokens(1, { sessionId: SESSION_ID });
    assert.notStrictEqual(accessToken, refreshToken);
  });

  it('aligne la date d expiration du refresh sur JWT_REFRESH_EXPIRES', () => {
    const previous = process.env.JWT_REFRESH_EXPIRES;
    process.env.JWT_REFRESH_EXPIRES = '2h';

    try {
      const before = Date.now();
      const { refreshExpiresAt } = generateTokens(1, { sessionId: SESSION_ID });
      const delta = refreshExpiresAt.getTime() - before;
      const expected = 2 * 60 * 60 * 1000;
      assert.ok(delta >= expected - 5_000 && delta <= expected + 5_000, `Delta=${delta}`);
    } finally {
      if (previous === undefined) {
        delete process.env.JWT_REFRESH_EXPIRES;
      } else {
        process.env.JWT_REFRESH_EXPIRES = previous;
      }
    }
  });
});

describe('JWT — verifyAccessToken', () => {
  it('vérifie un token valide et retourne le bon sub', () => {
    const { accessToken } = generateTokens(7, { sessionId: SESSION_ID });
    const payload = verifyAccessToken(accessToken);
    assert.strictEqual(payload.sub, 7);
    assert.strictEqual(payload.type, 'access');
    assert.strictEqual(payload.sid, SESSION_ID);
  });

  it('rejette un token expiré', () => {
    const jwt = require('jsonwebtoken');
    const expired = jwt.sign({ sub: 1, type: 'access' }, process.env.JWT_SECRET, { expiresIn: '-1s' });
    assert.throws(() => verifyAccessToken(expired), /expired/i);
  });

  it('rejette un token au mauvais type', () => {
    const { refreshToken } = generateTokens(1, { sessionId: SESSION_ID });
    assert.throws(() => verifyAccessToken(refreshToken), /type/i);
  });

  it('rejette un token avec un secret incorrect', () => {
    const jwt = require('jsonwebtoken');
    const fake = jwt.sign({ sub: 1, type: 'access' }, 'mauvais_secret');
    assert.throws(() => verifyAccessToken(fake));
  });
});

describe('JWT — verifyRefreshToken', () => {
  it('vérifie un refresh token valide', () => {
    const { refreshToken } = generateTokens(99, { sessionId: SESSION_ID });
    const payload = verifyRefreshToken(refreshToken);
    assert.strictEqual(payload.sub, 99);
    assert.strictEqual(payload.type, 'refresh');
    assert.strictEqual(payload.sid, SESSION_ID);
  });

  it('rejette un access token passé comme refresh', () => {
    const { accessToken } = generateTokens(1, { sessionId: SESSION_ID });
    assert.throws(() => verifyRefreshToken(accessToken));
  });

  it('rejette les JWT de transition sans famille de session', () => {
    const jwt = require('jsonwebtoken');
    const legacyAccess = jwt.sign({ sub: 1, type: 'access' }, process.env.JWT_SECRET, { expiresIn: '1h' });
    const legacyRefresh = jwt.sign({ sub: 1, type: 'refresh' }, process.env.JWT_SECRET, { expiresIn: '1h' });
    assert.throws(() => verifyAccessToken(legacyAccess), /session/i);
    assert.throws(() => verifyRefreshToken(legacyRefresh), /session/i);
  });
});
