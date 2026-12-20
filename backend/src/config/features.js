'use strict';

function isProAdvertisingEnabled() {
  return String(process.env.PRO_ADVERTISING_ENABLED || '').trim().toLowerCase() === 'true';
}

module.exports = { isProAdvertisingEnabled };
