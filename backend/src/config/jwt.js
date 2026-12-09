// ============================================================
//  JWT — Génération et vérification des tokens
// ============================================================

const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const { requireConfiguredEnv } = require('./env');

function getJwtSecret() {
  return requireConfiguredEnv('JWT_SECRET', {
    fallback: 'dev_secret_change_in_prod',
    minLength: 64,
  });
}

function getAccessSecret() {
  return getJwtSecret();
}

function getRefreshSecret() {
  return getJwtSecret();
}

function getAccessExpires() {
  return process.env.JWT_EXPIRES_IN || process.env.JWT_ACCESS_EXPIRES || '15m';
}

function getRefreshExpires() {
  return process.env.JWT_REFRESH_EXPIRES_IN || process.env.JWT_REFRESH_EXPIRES || '30d';
}

function parseDurationToMs(duration, fallbackMs = 30 * 24 * 60 * 60 * 1000) {
  const normalized = String(duration || '').trim();
  const match = normalized.match(/^(\d+)(ms|s|m|h|d|w)?$/i);
  if (!match) return fallbackMs;

  const amount = Number(match[1]);
  if (!Number.isFinite(amount) || amount <= 0) return fallbackMs;

  const unit = (match[2] || 'ms').toLowerCase();
  const multipliers = {
    ms: 1,
    s: 1000,
    m: 60 * 1000,
    h: 60 * 60 * 1000,
    d: 24 * 60 * 60 * 1000,
    w: 7 * 24 * 60 * 60 * 1000,
  };

  return Math.round(amount * (multipliers[unit] || 1));
}

function getRefreshExpiresMs() {
  return parseDurationToMs(getRefreshExpires());
}

function normalizeSessionId(sessionId) {
  const normalized = String(sessionId || '').trim();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(normalized)) {
    throw new jwt.JsonWebTokenError('Claim de session invalide');
  }
  return normalized;
}

function requireSessionClaim(payload) {
  payload.sid = normalizeSessionId(payload.sid);
  return payload;
}

/**
 * Génère un access token + refresh token pour un utilisateur
 */
const generateTokens = (userId, options = {}) => {
  const accessSecret = getAccessSecret();
  const refreshSecret = getRefreshSecret();
  const accessExpires = getAccessExpires();
  const refreshExpires = getRefreshExpires();
  const accessJti = crypto.randomUUID();
  const refreshJti = crypto.randomUUID();

  const sessionClaims = { sid: normalizeSessionId(options.sessionId) };

  const accessToken = jwt.sign(
    { sub: userId, type: 'access', ...sessionClaims },
    accessSecret,
    { expiresIn: accessExpires, jwtid: accessJti }
  );

  const refreshToken = jwt.sign(
    { sub: userId, type: 'refresh', ...sessionClaims },
    refreshSecret,
    { expiresIn: refreshExpires, jwtid: refreshJti }
  );

  // Date d'expiration du refresh token (pour la BDD) alignée sur JWT_REFRESH_EXPIRES
  const refreshExpiresAt = new Date(Date.now() + getRefreshExpiresMs());

  return { accessToken, refreshToken, refreshExpiresAt };
};

/**
 * Vérifie un access token et retourne le payload
 */
const verifyAccessToken = (token) => {
  const payload = jwt.verify(token, getAccessSecret());
  if (payload.type !== 'access') throw new jwt.JsonWebTokenError('Type de token invalide');
  return requireSessionClaim(payload);
};

/**
 * Vérifie un refresh token et retourne le payload
 */
const verifyRefreshToken = (token) => {
  const payload = jwt.verify(token, getRefreshSecret());
  if (payload.type !== 'refresh') throw new jwt.JsonWebTokenError('Type de token invalide');
  return requireSessionClaim(payload);
};

module.exports = {
  generateTokens,
  getJwtSecret,
  getRefreshExpires,
  getRefreshExpiresMs,
  verifyAccessToken,
  verifyRefreshToken,
};
