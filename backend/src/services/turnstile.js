'use strict';

const { isIP } = require('node:net');
const { getTrustedClientIp } = require('../utils/clientIp');
const { logger } = require('../utils/logger');
const { isConfiguredValue } = require('../config/env');
const { createHttpError } = require('./authAccountService');

const VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

function getTurnstileSecret() {
  return isConfiguredValue(process.env.TURNSTILE_SECRET_KEY)
    ? process.env.TURNSTILE_SECRET_KEY.trim()
    : '';
}

function isTurnstileEnabled() {
  return Boolean(getTurnstileSecret());
}

function isBrowserOriginRequest(req) {
  const origin = req?.headers?.origin || '';
  const referer = req?.headers?.referer || '';
  const base = process.env.BASE_URL || 'http://localhost:3000';

  try {
    const allowedOrigin = new URL(base).origin;
    if (origin) {
      return new URL(origin).origin === allowedOrigin;
    }
    if (referer) {
      return new URL(referer).origin === allowedOrigin;
    }
  } catch {
    return Boolean(origin || referer);
  }

  return false;
}

async function verifyTurnstileToken({ req, token, action } = {}) {
  const secret = getTurnstileSecret();
  if (!secret) {
    return { enabled: false, verified: true, skipped: true };
  }

  if (!isBrowserOriginRequest(req)) {
    return { enabled: true, verified: true, skipped: true };
  }

  const challengeToken = typeof token === 'string' ? token.trim() : '';
  if (!challengeToken) {
    throw createHttpError(403, 'Vérification anti-bot requise.', 'TURNSTILE_REQUIRED');
  }

  const payload = new URLSearchParams({
    secret,
    response: challengeToken,
  });

  // Express ne fait confiance qu'au dernier saut. Nginx fixe aussi X-Real-IP.
  const ip = getTrustedClientIp(req);
  if (isIP(ip) && req.ips?.length === 1 && req.ips[0] === ip &&
      req.headers?.['x-real-ip'] === ip && ip !== req.socket?.remoteAddress) {
    payload.set('remoteip', ip);
  }

  let response;
  try {
    response = await fetch(VERIFY_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: payload.toString(),
    });
  } catch (err) {
    throw createHttpError(503, 'Vérification anti-bot indisponible.', 'TURNSTILE_UNAVAILABLE');
  }

  if (!response.ok) {
    throw createHttpError(503, 'Vérification anti-bot indisponible.', 'TURNSTILE_UNAVAILABLE');
  }

  let data;
  try {
    data = await response.json();
  } catch {
    throw createHttpError(503, 'Vérification anti-bot indisponible.', 'TURNSTILE_UNAVAILABLE');
  }

  if (!data?.success) {
    const safeField = (value) => typeof value === 'string' &&
      !value.includes(secret) && !value.includes(challengeToken) ? value : null;
    logger.warn('turnstile_failed', {
      request_id: safeField(req.requestId),
      'error-codes': Array.isArray(data?.['error-codes']) ? data['error-codes'].map(safeField) : [],
      hostname: safeField(data?.hostname),
      action: safeField(data?.action),
      expected_action: safeField(action),
    });
    throw createHttpError(403, 'Vérification anti-bot échouée.', 'TURNSTILE_FAILED');
  }

  if (action && data.action !== action) {
    throw createHttpError(403, 'Vérification anti-bot invalide.', 'TURNSTILE_ACTION_MISMATCH');
  }

  return { enabled: true, verified: true, challenge: data };
}

module.exports = {
  isTurnstileEnabled,
  isBrowserOriginRequest,
  verifyTurnstileToken,
};
