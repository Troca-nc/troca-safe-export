'use strict';

const { verifyRefreshToken } = require('../config/jwt');
const { readRefreshToken } = require('../config/authCookies');
const { getTrustedClientIp } = require('../utils/clientIp');

function prepareRefreshRateLimit(req, _res, next) {
  const refreshToken = readRefreshToken(req);
  req.refreshToken = refreshToken;
  if (!refreshToken) {
    req.refreshRateLimitKey = `invalid:${getTrustedClientIp(req)}`;
    return next();
  }

  try {
    const payload = verifyRefreshToken(refreshToken);
    req.refreshTokenPayload = payload;
    req.refreshRateLimitKey = `session:${String(payload.sid)}`;
  } catch {
    req.refreshRateLimitKey = `invalid:${getTrustedClientIp(req)}`;
  }
  return next();
}

module.exports = { prepareRefreshRateLimit };
