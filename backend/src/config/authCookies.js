'use strict';

const { clearSecureCookie, getCookieValue, setSecureCookie } = require('./cookies');
const { getRefreshExpiresMs } = require('./jwt');

const REFRESH_COOKIE_NAME = 'kalico_refresh_token';
const REFRESH_COOKIE_PATH = '/api/auth/refresh';
const STALE_REFRESH_COOKIE_PATH = '/';

function setRefreshCookie(res, refreshToken) {
  clearSecureCookie(res, REFRESH_COOKIE_NAME, { path: STALE_REFRESH_COOKIE_PATH });
  setSecureCookie(res, REFRESH_COOKIE_NAME, refreshToken, {
    maxAge: getRefreshExpiresMs(),
    path: REFRESH_COOKIE_PATH,
  });
}

function clearRefreshCookies(res) {
  clearSecureCookie(res, REFRESH_COOKIE_NAME, { path: REFRESH_COOKIE_PATH });
  clearSecureCookie(res, REFRESH_COOKIE_NAME, { path: STALE_REFRESH_COOKIE_PATH });
}

function readRefreshToken(req) {
  return getCookieValue(req, REFRESH_COOKIE_NAME);
}

module.exports = {
  REFRESH_COOKIE_NAME,
  REFRESH_COOKIE_PATH,
  clearRefreshCookies,
  readRefreshToken,
  setRefreshCookie,
};
