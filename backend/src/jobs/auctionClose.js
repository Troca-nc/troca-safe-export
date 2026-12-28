'use strict';

const { scheduleTracked } = require('../services/jobRuntime');
const { BUSINESS_TIME_ZONE } = require('../config/timePolicy');
const { closeDue } = require('../services/auctionService');
const { logger } = require('../utils/logger');

function startAuctionCloseJob() {
  return scheduleTracked('* * * * *', async () => {
    try {
      await closeDue();
    } catch (error) {
      logger.error('auction_close_failed', { error });
    }
  }, { timezone: BUSINESS_TIME_ZONE });
}

module.exports = { startAuctionCloseJob };
