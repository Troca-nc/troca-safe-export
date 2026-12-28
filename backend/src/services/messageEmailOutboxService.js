'use strict';

const { withTransaction } = require('../config/database');
const { sendNewMessageEmail, sendMail } = require('./emailService');

const MAX_ATTEMPTS = 5;

async function enqueueMessageEmail(client, { messageId, conversationId, recipientUserId }) {
  if (!client || typeof client.query !== 'function') throw new TypeError('A transaction client is required');
  const values = [messageId, conversationId, recipientUserId].map(Number);
  if (values.some(value => !Number.isSafeInteger(value) || value <= 0)) {
    throw new TypeError('Positive message, conversation and recipient ids are required');
  }
  await client.query(
    `INSERT INTO message_email_outbox (message_id, conversation_id, recipient_user_id)
     VALUES ($1, $2, $3)
     ON CONFLICT (message_id) DO NOTHING`,
    values
  );
}

async function deliverNextMessageEmail() {
  return withTransaction(async client => {
    const { rows } = await client.query(
      `SELECT id, notification_id, message_id, conversation_id, recipient_user_id, attempts
       FROM message_email_outbox
       WHERE status = 'pending' AND available_at <= NOW()
       ORDER BY available_at, id
       LIMIT 1 FOR UPDATE SKIP LOCKED`
    );
    const item = rows[0];
    if (!item) return null;

    const targetResult = item.notification_id ? await client.query(
      `SELECT u.email, n.title, n.body FROM notifications n
       JOIN users u ON u.id=n.user_id
       WHERE n.id=$1 AND n.user_id=$2 AND u.deleted_at IS NULL`,
      [item.notification_id, item.recipient_user_id]
    ) : await client.query(
      `SELECT recipient.email, recipient.prenom,
              TRIM(CONCAT(sender.prenom, ' ', sender.nom)) AS sender_name,
              COALESCE(a.titre, e.title, 'votre échange') AS subject_title
       FROM messages m
       JOIN conversations c ON c.id = m.conv_id
       JOIN users sender ON sender.id = m.sender_id
       JOIN users recipient ON recipient.id = $2
       LEFT JOIN annonces a ON a.id = c.annonce_id
       LEFT JOIN events e ON e.id = c.event_id
       WHERE m.id = $1 AND m.conv_id = $3
         AND recipient.deleted_at IS NULL`,
      [item.message_id, item.recipient_user_id, item.conversation_id]
    );
    const target = targetResult.rows[0];
    if (!target?.email) {
      await client.query(
        `UPDATE message_email_outbox
         SET status = 'cancelled', last_error_code = 'RECIPIENT_UNAVAILABLE'
         WHERE id = $1`,
        [item.id]
      );
      return { id: item.id, status: 'cancelled', errorCode: 'RECIPIENT_UNAVAILABLE' };
    }

    let errorCode = null;
    let cancelled = false;
    try {
      const result = item.notification_id ? await sendMail({
        to: target.email,
        subject: target.title,
        text: target.body,
      }) : await sendNewMessageEmail(
        target.email,
        target.prenom,
        target.sender_name || 'Un utilisateur',
        target.subject_title,
        item.conversation_id,
        item.recipient_user_id
      );
      if (result === null) cancelled = true;
      else if (result?.simulated || !Array.isArray(result?.accepted) || result.accepted.length === 0) {
        errorCode = 'SMTP_NOT_ACCEPTED';
      }
    } catch {
      errorCode = 'SMTP_SEND_FAILED';
    }

    if (cancelled) {
      await client.query(
        `UPDATE message_email_outbox
         SET status = 'cancelled', last_error_code = 'PREFERENCE_DISABLED'
         WHERE id = $1`,
        [item.id]
      );
      return { id: item.id, status: 'cancelled', errorCode: 'PREFERENCE_DISABLED' };
    }

    const attempts = Number(item.attempts) + 1;
    if (errorCode) {
      const status = attempts >= MAX_ATTEMPTS ? 'dead' : 'pending';
      const delaySeconds = Math.min(3600, 60 * (2 ** (attempts - 1)));
      await client.query(
        `UPDATE message_email_outbox
         SET status = $2, attempts = $3,
             available_at = NOW() + $4 * INTERVAL '1 second', last_error_code = $5
         WHERE id = $1`,
        [item.id, status, attempts, delaySeconds, errorCode]
      );
      return { id: item.id, status, errorCode };
    }

    await client.query(
      `UPDATE message_email_outbox
       SET status = 'sent', attempts = $2, sent_at = NOW(), last_error_code = NULL
       WHERE id = $1`,
      [item.id, attempts]
    );
    return { id: item.id, status: 'sent' };
  });
}

module.exports = { enqueueMessageEmail, deliverNextMessageEmail };
