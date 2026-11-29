'use strict';

const assert = require('assert');
const { load } = require('./paymentTransactionHarness');
const { applyCurrentProEntitlement } = require('../services/proEntitlementService');
const SESSION_ID = '123e4567-e89b-42d3-a456-426614174000';

function harness({ user = { id: 7, banned_until: null }, tokenState = 'valid', queryError = false } = {}) {
  const queries = [];
  const sessionUser = user && {
    auth_session_id: SESSION_ID,
    auth_session_revoked_at: null,
    auth_session_expires_at: new Date(Date.now() + 86_400_000).toISOString(),
    ...user,
  };
  const auth = load('middleware/auth.js', {
    '../config/jwt': {
      verifyAccessToken(token) {
        if (tokenState === 'invalid') {
          const error = new Error('Synthetic invalid token');
          error.name = 'JsonWebTokenError';
          throw error;
        }
        return { sub: 7, sid: SESSION_ID, token };
      },
    },
    '../config/database': {
      async query(sql, params) {
        queries.push({ sql, params: Array.from(params) });
        assert.match(sql, /banned_until/);
        assert.match(sql, /deleted_at IS NULL/);
        if (queryError) throw new Error('Synthetic DB failure');
        return { rows: sessionUser ? [sessionUser] : [] };
      },
    },
    '../services/authAccountService': {
      async isAccessTokenBlacklisted() { return tokenState === 'revoked'; },
    },
    '../services/proEntitlementService': { applyCurrentProEntitlement },
  }, { process: { env: { NODE_ENV: 'test' } }, Date });
  async function invoke(header = 'Bearer synthetic') {
    const req = { headers: header ? { authorization: header } : {} };
    let calls = 0;
    let nextError = null;
    await auth.optionalAuth(req, {}, (error) => { calls++; nextError = error || null; });
    return { req, calls, nextError };
  }
  return { invoke, queries };
}

async function run() {
  let count = 0;
  async function check(label, fn) { await fn(); count++; console.log(`  OK ${label}`); }
  await check('active account is attached', async () => {
    const h = harness(); const result = await h.invoke();
    assert.strictEqual(result.req.user.id, 7); assert.strictEqual(result.calls, 1); assert.strictEqual(h.queries.length, 1);
  });
  await check('future ban becomes anonymous', async () => {
    const result = await harness({ user: { id: 7, banned_until: new Date(Date.now() + 60000).toISOString() } }).invoke();
    assert.strictEqual(result.req.user, null); assert.strictEqual(result.calls, 1);
  });
  await check('past ban remains authenticated', async () => {
    const result = await harness({ user: { id: 7, banned_until: new Date(Date.now() - 60000).toISOString() } }).invoke();
    assert.strictEqual(result.req.user.id, 7);
  });
  for (const tokenState of ['revoked', 'invalid']) {
    await check(`${tokenState} token becomes anonymous`, async () => {
      const h = harness({ tokenState }); const result = await h.invoke();
      assert.strictEqual(result.req.user, null); assert.strictEqual(result.calls, 1);
      assert.strictEqual(h.queries.length, 0);
    });
  }
  await check('missing account becomes anonymous', async () => {
    assert.strictEqual((await harness({ user: null }).invoke()).req.user, null);
  });
  await check('database failure reports auth dependency unavailability', async () => {
    const result = await harness({ queryError: true }).invoke();
    assert.strictEqual(result.calls, 1);
    assert.strictEqual(result.nextError.status, 503);
    assert.strictEqual(result.nextError.code, 'AUTH_DEPENDENCY_UNAVAILABLE');
  });
  await check('missing bearer token stays anonymous without query', async () => {
    const h = harness(); const result = await h.invoke(null);
    assert.strictEqual(result.req.user, null); assert.strictEqual(result.calls, 1); assert.strictEqual(h.queries.length, 0);
  });
  console.log(`Optional authentication ban policy: ${count} checks passed (isolated middleware).`);
}

const completion = run();
if (require.main === module) completion.catch((error) => { console.error(error); process.exitCode = 1; });
module.exports = completion;
