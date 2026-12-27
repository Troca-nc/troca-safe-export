'use strict';

const assert = require('node:assert/strict');
const { describe, it } = require('./helpers');
const { verifyTurnstileToken } = require('../services/turnstile');
const { logger } = require('../utils/logger');

describe('Turnstile Siteverify', () => {
  it('journalise le refus sans secrets et ne transmet que les paramètres autorisés', async () => {
    const original = { fetch: global.fetch, warn: logger.warn, secret: process.env.TURNSTILE_SECRET_KEY };
    const secret = 'private-key-for-test';
    const token = 'single-use-challenge';
    const ip = '203.0.113.42';
    const req = {
      requestId: 'request-42', ip, ips: [ip],
      headers: {
        origin: new URL(process.env.BASE_URL || 'http://localhost:3000').origin,
        'x-real-ip': ip, 'x-forwarded-for': '198.51.100.9, ' + ip,
      },
    };
    const input = { req, token, action: 'login' };
    const warnings = [];
    let payload;
    let data = {
      success: false, 'error-codes': ['timeout-or-duplicate'], hostname: 'kalico.nc',
      action: 'register', response: token, secret,
    };
    try {
      process.env.TURNSTILE_SECRET_KEY = secret;
      logger.warn = (message, fields) => warnings.push({ message, fields });
      global.fetch = async (_, options) => {
        payload = Object.fromEntries(new URLSearchParams(options.body));
        return { ok: true, json: async () => data };
      };
      await assert.rejects(verifyTurnstileToken(input), { status: 403, code: 'TURNSTILE_FAILED' });
      assert.deepEqual(payload, { secret, response: token, remoteip: ip });
      assert.deepEqual(warnings, [{
        message: 'turnstile_failed',
        fields: {
          request_id: 'request-42', 'error-codes': ['timeout-or-duplicate'],
          hostname: 'kalico.nc', action: 'register', expected_action: 'login',
        },
      }]);
      data = { success: false, 'error-codes': [secret], hostname: token };
      await assert.rejects(verifyTurnstileToken(input), { code: 'TURNSTILE_FAILED' });
      assert.ok(!JSON.stringify(warnings).includes(secret));
      assert.ok(!JSON.stringify(warnings).includes(token));
      for (const action of ['register', undefined]) {
        data = { success: true, action };
        await assert.rejects(verifyTurnstileToken(input), { code: 'TURNSTILE_ACTION_MISMATCH' });
      }
      data = { success: true, action: 'login' };
      for (const overrides of [{ ips: [] }, { ip: 'unknown' }, { ips: ['198.51.100.9'] }]) {
        await verifyTurnstileToken({ ...input, req: { ...req, ...overrides } });
        assert.ok(!('remoteip' in payload));
      }
    } finally {
      global.fetch = original.fetch;
      logger.warn = original.warn;
      if (original.secret === undefined) delete process.env.TURNSTILE_SECRET_KEY;
      else process.env.TURNSTILE_SECRET_KEY = original.secret;
    }
  });
});
