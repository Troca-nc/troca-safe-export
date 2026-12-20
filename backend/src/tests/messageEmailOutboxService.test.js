'use strict';

const assert = require('assert');
const { describe, it } = require('./helpers');
const { load } = require('./paymentTransactionHarness');

function harness(sendNewMessageEmail, attempts = 0) {
  const updates = [];
  const client = {
    async query(sql, params = []) {
      const normalized = sql.replace(/\s+/g, ' ').trim();
      if (normalized.includes('FROM message_email_outbox')) {
        return { rows: [{ id: 9, message_id: 12, conversation_id: 42, recipient_user_id: 8, attempts }] };
      }
      if (normalized.includes('FROM messages m')) {
        return { rows: [{
          email: 'recipient@example.invalid', prenom: 'Lina', sender_name: 'Noa Test', subject_title: 'Vélo',
        }] };
      }
      if (normalized.startsWith('UPDATE message_email_outbox')) {
        updates.push({ sql: normalized, params });
        return { rows: [], rowCount: 1 };
      }
      throw new Error(`Unexpected query: ${normalized}`);
    },
  };
  const service = load('services/messageEmailOutboxService.js', {
    '../config/database': { withTransaction: async (callback) => callback(client) },
    './emailService': { sendNewMessageEmail },
  });
  return { service, updates };
}

describe('messageEmailOutboxService', () => {
  it('programme une nouvelle tentative avec délai croissant après un échec SMTP', async () => {
    const { service, updates } = harness(async () => { throw new Error('SMTP unavailable'); });
    const result = await service.deliverNextMessageEmail();
    assert.strictEqual(result.id, 9);
    assert.strictEqual(result.status, 'pending');
    assert.strictEqual(result.errorCode, 'SMTP_SEND_FAILED');
    assert.strictEqual(JSON.stringify(updates[0].params), JSON.stringify([9, 'pending', 1, 60, 'SMTP_SEND_FAILED']));
  });

  it('passe en dead après la cinquième tentative', async () => {
    const { service, updates } = harness(async () => ({ accepted: [] }), 4);
    const result = await service.deliverNextMessageEmail();
    assert.strictEqual(result.status, 'dead');
    assert.strictEqual(JSON.stringify(updates[0].params), JSON.stringify([9, 'dead', 5, 960, 'SMTP_NOT_ACCEPTED']));
  });

  it('marque envoyé uniquement après acceptation SMTP', async () => {
    const { service, updates } = harness(async () => ({ accepted: ['recipient@example.invalid'] }));
    const result = await service.deliverNextMessageEmail();
    assert.strictEqual(result.id, 9);
    assert.strictEqual(result.status, 'sent');
    assert.match(updates[0].sql, /status = 'sent'/);
    assert.strictEqual(JSON.stringify(updates[0].params), JSON.stringify([9, 1]));
  });

  it('annule sans nouvel essai quand les préférences désactivent l’e-mail', async () => {
    const { service, updates } = harness(async () => null);
    const result = await service.deliverNextMessageEmail();
    assert.strictEqual(result.id, 9);
    assert.strictEqual(result.status, 'cancelled');
    assert.strictEqual(result.errorCode, 'PREFERENCE_DISABLED');
    assert.match(updates[0].sql, /PREFERENCE_DISABLED/);
  });
});
