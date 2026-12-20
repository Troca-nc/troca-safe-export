'use strict';

const { scheduleTracked } = require('../services/jobRuntime');
const { BUSINESS_TIME_ZONE } = require('../config/timePolicy');
const { deliverNextMessageEmail } = require('../services/messageEmailOutboxService');
const { logger } = require('../utils/logger');

function startMessageEmailOutboxJob() {
  let busy = false;
  return scheduleTracked('* * * * *', async () => {
    if (busy) return;
    busy = true;
    try {
      for (let index = 0; index < 10; index++) {
        const result = await deliverNextMessageEmail();
        if (!result) break;
        if (result.status === 'dead') logger.error('message_email_outbox_dead', result);
        else logger.info('message_email_outbox_result', result);
      }
    } catch (error) {
      logger.error('message_email_outbox_processing_failed', { error });
    } finally {
      busy = false;
    }
  }, { timezone: BUSINESS_TIME_ZONE });
}

module.exports = { startMessageEmailOutboxJob };
