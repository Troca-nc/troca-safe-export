'use strict';

// ============================================================
//  Kalico — Service Email (nodemailer)
//  Centralise tous les envois transactionnels du backend
// ============================================================

const { isConfiguredValue } = require('../config/env');
const { query } = require('../config/database');
const { ensureNotificationPreferences, issueNotificationUnsubscribeToken } = require('./notificationPreferencesService');
const { generateQrCode } = require('./qrCodeService');
const { logger } = require('../utils/logger');
const path = require('path');

const MOJIBAKE_PATTERN = /(?:\u00c3[\u0080-\u00bf]|\u00c2[\u0080-\u00bf]|\u00e2(?:\u20ac|\u2020|\u0153|\u008f|\u201d|\u0161|\u009d|\u02dc)|\u00f0\u0178|\u00ef\u00bf\u00bd|\uFFFD|[\u0080-\u009f])/u;

function assertValidMailEncoding({ subject = '', html = '', text = '' }) {
  if ([subject, html, text].some((value) => MOJIBAKE_PATTERN.test(String(value)))) {
    const error = new Error('Email content contains invalid text encoding');
    error.code = 'EMAIL_ENCODING_INVALID';
    throw error;
  }
}

// ── Transporter SMTP ─────────────────────────────────────────

let _transporter = null;

function getTransporter() {
  if (_transporter) return _transporter;

  const nodemailer = require('nodemailer');

  if (!isConfiguredValue(process.env.SMTP_HOST) || !isConfiguredValue(process.env.SMTP_USER) || !isConfiguredValue(process.env.SMTP_PASS)) {
    console.warn('[email] Variables SMTP manquantes — emails désactivés');
    return null;
  }

  _transporter = nodemailer.createTransport({
    host:   process.env.SMTP_HOST.trim(),
    port:   Number(process.env.SMTP_PORT || 587),
    secure: Number(process.env.SMTP_PORT) === 465,
    auth: {
      user: process.env.SMTP_USER.trim(),
      pass: process.env.SMTP_PASS.trim(),
    },
  });

  return _transporter;
}

// ── Envoi générique ──────────────────────────────────────────

async function sendMail({ to, subject, html, text, replyTo, cc, bcc, attachments = [] }) {
  assertValidMailEncoding({ subject, html, text });

  const transporter = getTransporter();
  if (!transporter) {
    logger.info(`[email] (simulé) → ${to} | ${subject}`);
    return { simulated: true };
  }

  return transporter.sendMail({
    from:    `"Kalico" <${process.env.SMTP_FROM || process.env.SMTP_USER}>`,
    to,
    subject,
    html,
    text: text || html.replace(/<[^>]+>/g, ''),
    attachments,
    ...(replyTo ? { replyTo } : {}),
    ...(cc ? { cc } : {}),
    ...(bcc ? { bcc } : {}),
  });
}

// ── Templates ────────────────────────────────────────────────

const BASE_URL = () => process.env.BASE_URL || 'https://kalico.nc';
async function notificationUnsubscribeUrl(userId, kind) {
  if (!userId) return null;
  const token = await issueNotificationUnsubscribeToken(userId, kind);
  return token ? `${BASE_URL()}/api/users/notifications/unsubscribe/${token}` : null;
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildNotificationFooter({ manageUrl, unsubscribeUrl, unsubscribeLabel = 'Se désabonner' }) {
  const manageLink = manageUrl
    ? `<a href="${manageUrl}" style="color:#9ca3af;">Gérer mes notifications</a>`
    : '';
  const unsubscribeLink = unsubscribeUrl
    ? `<a href="${unsubscribeUrl}" style="color:#9ca3af;">${escapeHtml(unsubscribeLabel)}</a>`
    : '';

  const separator = manageLink && unsubscribeLink ? ' · ' : '';
  return `
    <p style="color:#9ca3af;font-size:12px;margin-top:24px;line-height:1.6;">
      ${manageLink}${separator}${unsubscribeLink}
    </p>
  `;
}

function buildListingBoostEstimate(daysLeft = 3) {
  const safeDaysLeft = Number.isFinite(Number(daysLeft)) ? Number(daysLeft) : 3;
  if (safeDaysLeft <= 1) {
    return 'Un boost peut aider à relancer immédiatement la visibilité de votre annonce.';
  }
  if (safeDaysLeft === 2 || safeDaysLeft === 3) {
    return 'Un boost peut offrir jusqu’à +45 % de visibilité estimée sur les premiers jours.';
  }
  if (safeDaysLeft <= 5) {
    return 'Un boost peut offrir jusqu’à +35 % de visibilité estimée sur la période restante.';
  }
  return 'Un boost peut aider à garder votre annonce plus visible au moment clé.';
}

function buildListingEmail({
  prenom,
  subject,
  headline,
  intro,
  listingTitle,
  listingMeta = '',
  ctaLabel,
  ctaUrl,
  footerManageUrl = `${BASE_URL()}/parametres/notifications`,
  unsubscribeUrl = null,
  unsubscribeLabel = 'Se désabonner',
  extraHtml = '',
}) {
  const ctaHtml = ctaLabel && ctaUrl
    ? `<a class="btn" href="${ctaUrl}">${escapeHtml(ctaLabel)}</a>`
    : '';

  return {
    subject,
    html: baseTemplate(`
      <p>Bonjour ${escapeHtml(prenom)},</p>
      <p>${intro}</p>
      <div style="border:1px solid #e5e7eb;border-radius:14px;padding:16px 18px;margin:18px 0;background:#f8fafc;">
        <p style="margin:0 0 8px;font-size:12px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#64748b;">${escapeHtml(headline)}</p>
        <p style="margin:0;font-size:18px;font-weight:700;color:#0f172a;">${escapeHtml(listingTitle)}</p>
        ${listingMeta ? `<p style="margin:6px 0 0;color:#475569;font-size:14px;">${listingMeta}</p>` : ''}
      </div>
      ${extraHtml}
      ${ctaHtml}
      ${buildNotificationFooter({
        manageUrl: footerManageUrl,
        unsubscribeUrl,
        unsubscribeLabel,
      })}
    `),
  };
}

function baseTemplate(content, { logoSrc = `${BASE_URL()}/brand/kalico1.svg` } = {}) {
  return `<!DOCTYPE html>
<html lang="fr">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Kalico</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; margin: 0; padding: 0; background: #f5f5f5; }
    .wrapper { max-width: 560px; margin: 40px auto; background: #fff; border-radius: 12px; overflow: hidden; box-shadow: 0 2px 12px rgba(0,0,0,.08); }
    .header { background: #0a7ea4; padding: 24px 32px; }
    .header img { display: block; width: 126px; max-width: 100%; height: auto; border: 0; color: #fff; font-size: 22px; font-weight: 700; }
    .body { padding: 32px; color: #1f2937; line-height: 1.6; }
    .body p { margin: 0 0 16px; }
    .btn { display: inline-block; background: #2563eb; color: #fff !important; padding: 12px 28px; border-radius: 8px; text-decoration: none; font-weight: 600; font-size: 15px; margin: 8px 0 24px; }
    .footer { padding: 20px 32px; background: #f9fafb; color: #9ca3af; font-size: 12px; border-top: 1px solid #e5e7eb; }
    .footer a { color: #9ca3af; }
  </style>
</head>
<body>
  <div class="wrapper">
    <div class="header"><img src="${logoSrc}" width="126" alt="Kalico"></div>
    <div class="body">${content}</div>
    <div class="footer">
      Kalico — La plateforme de petites annonces de Nouvelle-Calédonie<br>
      <a href="${BASE_URL()}/politique-de-confidentialite">Confidentialité</a> ·
      <a href="${BASE_URL()}/cgu">CGU</a>
    </div>
  </div>
</body>
</html>`;
}

// ── Emails spécifiques ───────────────────────────────────────

/**
 * Email de réinitialisation de mot de passe
 */
async function sendResetEmail(to, token) {
  const link = `${BASE_URL()}/mot-de-passe-oublie/reset?token=${token}`;
  return sendMail({
    to,
    subject: 'Réinitialisation de votre mot de passe Kalico',
    html: baseTemplate(`
      <p>Bonjour,</p>
      <p>Vous avez demandé à réinitialiser votre mot de passe. Cliquez sur le bouton ci-dessous — ce lien est valable <strong>1 heure</strong>.</p>
      <a class="btn" href="${link}">Réinitialiser mon mot de passe</a>
      <p>Si vous n'êtes pas à l'origine de cette demande, ignorez cet email. Votre mot de passe restera inchangé.</p>
      <p style="color:#6b7280;font-size:13px;">Lien : <a href="${link}">${link}</a></p>
    `),
  });
}

/**
 * Email de bienvenue après inscription
 */
async function sendWelcomeEmail(to, prenom) {
  return sendMail({
    to,
    subject: `Bienvenue sur Kalico, ${prenom} ! 🎉`,
    html: baseTemplate(`
      <p>Bonjour ${prenom},</p>
      <p>Votre compte Kalico est créé ! Vous pouvez dès maintenant publier des annonces, contacter des vendeurs et troquer sur toute la Nouvelle-Calédonie.</p>
      <a class="btn" href="${BASE_URL()}/annonces/nouvelle">Publier ma première annonce</a>
      <p>Des questions ? Consultez notre <a href="${BASE_URL()}/cgu">guide d'utilisation</a> ou répondez simplement à cet email.</p>
    `),
  });
}

/**
 * Email de confirmation d'email
 */
async function sendVerificationEmail(to, prenom, token) {
  const link = `${BASE_URL()}/verification-email?token=${token}`;
  return sendMail({
    to,
    subject: 'Confirmez votre email Kalico',
    html: baseTemplate(`
      <p>Bonjour ${prenom},</p>
      <p>Merci pour votre inscription sur Kalico. Pour activer votre compte et valider votre email, cliquez sur le bouton ci-dessous.</p>
      <a class="btn" href="${link}">Confirmer mon email</a>
      <p>Ce lien est valable pendant <strong>24 heures</strong>.</p>
      <p style="color:#6b7280;font-size:13px;">Lien : <a href="${link}">${link}</a></p>
    `),
  });
}

/**
 * Email de notification d'alerte de recherche
 */
async function sendAlertEmail(to, prenom, alert, annonces) {
  if (!annonces.length) return null;
  const prefs = alert?.user_id ? await ensureNotificationPreferences(alert.user_id) : null;
  if (prefs && prefs.email_search_alert === false) return null;

  const unsubLink = `${BASE_URL()}/api/alerts/unsubscribe/${alert.unsubscribe_token}`;
  const annonceCards = annonces.slice(0, 5).map((a) => `
    <div style="border:1px solid #e5e7eb;border-radius:8px;padding:14px 16px;margin-bottom:12px;">
      <a href="${BASE_URL()}/annonces/${a.id}" style="font-weight:600;color:#2563eb;text-decoration:none;font-size:15px;">${a.titre}</a>
      <p style="margin:6px 0 0;color:#374151;">${a.prix != null ? `${Number(a.prix).toLocaleString('fr-NC')} XPF` : 'Prix à débattre'} · ${a.commune || ''}</p>
    </div>
  `).join('');

  return sendMail({
    to,
    subject: `${annonces.length} nouvelle${annonces.length > 1 ? 's' : ''} annonce${annonces.length > 1 ? 's' : ''} pour "${alert.label}"`,
    html: baseTemplate(`
      <p>Bonjour ${prenom},</p>
      <p>De nouvelles annonces correspondent à votre alerte <strong>"${alert.label}"</strong> :</p>
      ${annonceCards}
      ${annonces.length > 5 ? `<p><a href="${BASE_URL()}/annonces?q=${encodeURIComponent(alert.label)}">Voir toutes les annonces →</a></p>` : ''}
      ${buildNotificationFooter({
        manageUrl: `${BASE_URL()}/parametres/notifications`,
        unsubscribeUrl: unsubLink,
      })}
    `),
  });
}

/**
 * Email notification nouveau message
 */
async function sendNewMessageEmail(to, prenom, senderName, annonceTitle, convId, recipientUserId = null) {
  const prefs = recipientUserId ? await ensureNotificationPreferences(recipientUserId) : null;
  if (prefs && prefs.email_new_message === false) return null;

  const link = `${BASE_URL()}/messages/${convId}`;
  const unsubLink = recipientUserId ? await notificationUnsubscribeUrl(recipientUserId, 'new_message') : null;
  return sendMail({
    to,
    subject: `${escapeHtml(senderName)} vous a envoyé un message sur Kalico`,
    html: baseTemplate(`
      <p>Bonjour ${prenom},</p>
      <p><strong>${escapeHtml(senderName)}</strong> vous a envoyé un message concernant l'annonce <strong>"${escapeHtml(annonceTitle)}"</strong>.</p>
      <a class="btn" href="${link}">Lire le message</a>
      <p style="color:#6b7280;font-size:13px;">Vous recevez cet email car vous avez une conversation active sur Kalico.</p>
      ${buildNotificationFooter({
        manageUrl: `${BASE_URL()}/parametres/notifications`,
        unsubscribeUrl: unsubLink,
        unsubscribeLabel: 'Ne plus recevoir les messages par email',
      })}
    `),
  });
}

async function sendPerformanceReportEmail({ to, prenom, report, recipientUserId }) {
  const prefs = recipientUserId ? await ensureNotificationPreferences(recipientUserId) : null;
  if (prefs && (prefs.email_performance_report === false || prefs.performance_report_frequency === 'never')) {
    return null;
  }

  const isPro = Boolean(report?.is_pro);
  const title = isPro
    ? 'Votre rapport business Kalico'
    : 'Votre rapport d’activité Kalico';
  const sections = (report?.listings || []).slice(0, isPro ? 5 : 3).map((item) => `
    <tr>
      <td style="padding:10px 12px;border-bottom:1px solid #e5e7eb;">${escapeHtml(item.title || 'Annonce')}</td>
      <td style="padding:10px 12px;border-bottom:1px solid #e5e7eb;text-align:right;">${Number(item.views || 0).toLocaleString('fr-FR')}</td>
      <td style="padding:10px 12px;border-bottom:1px solid #e5e7eb;text-align:right;">${Number(item.clicks || 0).toLocaleString('fr-FR')}</td>
      <td style="padding:10px 12px;border-bottom:1px solid #e5e7eb;text-align:right;">${Number(item.favorites || 0).toLocaleString('fr-FR')}</td>
    </tr>
  `).join('');

  const unsubLink = recipientUserId ? await notificationUnsubscribeUrl(recipientUserId, 'performance_report') : null;

  const summaryCards = `
    <div style="display:flex;gap:12px;flex-wrap:wrap;margin:22px 0;">
      <div style="flex:1;min-width:140px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:14px;padding:14px 16px;">
        <div style="font-size:12px;color:#64748b;text-transform:uppercase;letter-spacing:.08em;">Vues</div>
        <div style="font-size:26px;font-weight:700;color:#0f172a;margin-top:6px;">${Number(report?.totals?.views || 0).toLocaleString('fr-FR')}</div>
      </div>
      <div style="flex:1;min-width:140px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:14px;padding:14px 16px;">
        <div style="font-size:12px;color:#64748b;text-transform:uppercase;letter-spacing:.08em;">Clics</div>
        <div style="font-size:26px;font-weight:700;color:#0f172a;margin-top:6px;">${Number(report?.totals?.clicks || 0).toLocaleString('fr-FR')}</div>
      </div>
      <div style="flex:1;min-width:140px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:14px;padding:14px 16px;">
        <div style="font-size:12px;color:#64748b;text-transform:uppercase;letter-spacing:.08em;">Favoris</div>
        <div style="font-size:26px;font-weight:700;color:#0f172a;margin-top:6px;">${Number(report?.totals?.favorites || 0).toLocaleString('fr-FR')}</div>
      </div>
    </div>
  `;

  return sendMail({
    to,
    subject: isPro ? '📈 Votre rapport business Kalico' : '📊 Votre rapport Kalico',
    html: baseTemplate(`
      <p>Bonjour ${escapeHtml(prenom)},</p>
      <p>${isPro
        ? 'Voici le suivi de vos annonces pour cette période. Vous pouvez adapter la récurrence dans votre dashboard.'
        : 'Voici un aperçu simple de la performance de vos annonces publiées sur Kalico.'}
      </p>
      ${summaryCards}
      <div style="margin-top:22px;">
        <table style="width:100%;border-collapse:collapse;font-size:14px;">
          <thead>
            <tr style="background:#f8fafc;">
              <th style="text-align:left;padding:10px 12px;border-bottom:1px solid #e5e7eb;">Annonce</th>
              <th style="text-align:right;padding:10px 12px;border-bottom:1px solid #e5e7eb;">Vues</th>
              <th style="text-align:right;padding:10px 12px;border-bottom:1px solid #e5e7eb;">Clics</th>
              <th style="text-align:right;padding:10px 12px;border-bottom:1px solid #e5e7eb;">Favoris</th>
            </tr>
          </thead>
          <tbody>${sections || '<tr><td colspan="4" style="padding:16px 12px;color:#64748b;">Aucune annonce active sur cette période.</td></tr>'}</tbody>
        </table>
      </div>
      <p style="color:#6b7280;font-size:13px;margin-top:18px;">Période de suivi : ${escapeHtml(report?.period_label || 'derniers jours')}</p>
      ${buildNotificationFooter({
        manageUrl: `${BASE_URL()}/parametres/notifications`,
        unsubscribeUrl: unsubLink,
        unsubscribeLabel: 'Ne plus recevoir ce rapport par email',
      })}
    `),
  });
}

async function sendBoostActivatedEmail(to, prenom, details = {}, recipientUserId) {
  const prefs = recipientUserId ? await ensureNotificationPreferences(recipientUserId) : null;
  if (prefs && prefs.email_boost_activated === false) return null;

  const boostDays = Number(details.boostDays || 0);
  const unsubscribeUrl = recipientUserId ? await notificationUnsubscribeUrl(recipientUserId, 'boost_activated') : null;

  const payload = buildListingEmail({
    prenom,
    subject: '[Kalico] Votre boost est activé',
    headline: 'Boost activé',
    intro: `Votre boost <strong>${escapeHtml(details.boostLabel || 'Boost')}</strong> est maintenant actif sur Kalico.`,
    listingTitle: details.annonceTitle || 'Votre annonce',
    listingMeta: 'Votre annonce gagne en visibilité et commence à remonter dans les classements.',
    ctaLabel: 'Gérer mon annonce boostée',
    ctaUrl: details.annonceId ? `${BASE_URL()}/annonces/${details.annonceId}/edit` : `${BASE_URL()}/parametres/notifications`,
    unsubscribeUrl,
    unsubscribeLabel: 'Ne plus recevoir les emails de boost',
    extraHtml: boostDays
      ? `<p style="margin:0;color:#374151;font-size:14px;">Durée active : <strong>${boostDays} jour${boostDays > 1 ? 's' : ''}</strong>.</p>`
      : '',
  });

  return sendMail({ to, subject: payload.subject, html: payload.html });
}

async function sendOfferReceivedEmail(to, prenom, details = {}, recipientUserId) {
  const prefs = recipientUserId ? await ensureNotificationPreferences(recipientUserId) : null;
  if (prefs && prefs.email_offer_received === false) return null;

  const amountXpf = Number(details.amountXpf || 0);
  const unsubscribeUrl = recipientUserId ? await notificationUnsubscribeUrl(recipientUserId, 'offer_received') : null;

  const payload = buildListingEmail({
    prenom,
    subject: `[Kalico] Nouvelle offre reçue pour "${details.annonceTitle || 'votre annonce'}"`,
    headline: 'Offre de prix reçue',
    intro: `<strong>${escapeHtml(details.buyerName || 'Un acheteur')}</strong> vous a envoyé une offre sur la messagerie Kalico.`,
    listingTitle: details.annonceTitle || 'Annonce',
    listingMeta: amountXpf
      ? `Montant proposé : <strong>${amountXpf.toLocaleString('fr-FR')} XPF</strong>`
      : 'Nouvelle offre disponible dans la conversation.',
    ctaLabel: 'Voir la conversation',
    ctaUrl: `${BASE_URL()}/messages/${details.convId}`,
    unsubscribeUrl,
    unsubscribeLabel: 'Ne plus recevoir les offres par email',
  });

  return sendMail({ to, subject: payload.subject, html: payload.html });
}

async function sendListingExpiringEmail(to, prenom, details = {}, recipientUserId) {
  const prefs = recipientUserId ? await ensureNotificationPreferences(recipientUserId) : null;
  if (prefs && prefs.email_listing_expiring === false) return null;

  const daysLeft = Number(details.daysLeft || 3);
  const unsubscribeUrl = recipientUserId ? await notificationUnsubscribeUrl(recipientUserId, 'listing_expiring') : null;
  const listingEditUrl = details.annonceId
    ? `${BASE_URL()}/annonces/nouvelle?edit=${details.annonceId}`
    : `${BASE_URL()}/annonces/nouvelle`;
  const boostUrl = details.annonceId
    ? `${BASE_URL()}/annonces/${details.annonceId}`
    : `${BASE_URL()}/pro`;

  const payload = buildListingEmail({
    prenom,
    subject: `[Kalico] Votre annonce expire dans ${daysLeft} jour${daysLeft > 1 ? 's' : ''}`,
    headline: 'Annonce bientôt expirée',
    intro: `Votre annonce <strong>${escapeHtml(details.annonceTitle || 'Kalico')}</strong> arrive à échéance dans ${daysLeft} jour${daysLeft > 1 ? 's' : ''}.`,
    listingTitle: details.annonceTitle || 'Annonce',
    listingMeta: `Il vous reste environ <strong>${daysLeft} jour${daysLeft > 1 ? 's' : ''}</strong> avant l'expiration.`,
    unsubscribeUrl,
    unsubscribeLabel: 'Ne plus recevoir les rappels d’expiration',
    extraHtml: `
      <div style="margin:18px 0 22px;padding:16px 18px;border:1px solid #fde68a;border-radius:14px;background:#fffbeb;">
        <p style="margin:0 0 6px;font-size:12px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#b45309;">Conseil visibilité</p>
        <p style="margin:0;color:#92400e;font-size:14px;line-height:1.6;">${escapeHtml(buildListingBoostEstimate(daysLeft))}</p>
      </div>
      <div style="margin:0 0 18px;padding:14px 18px;border:1px solid #dbeafe;border-radius:14px;background:#eff6ff;">
        <p style="margin:0 0 6px;font-size:12px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#0369a1;">Action conseillée</p>
        <p style="margin:0;color:#0f172a;font-size:14px;line-height:1.6;">Renouvelez maintenant pour prolonger la publication, ou booster pour relancer la visibilité au moment où votre annonce commence à ralentir.</p>
      </div>
      <div style="display:flex;gap:12px;flex-wrap:wrap;margin:14px 0 22px;">
        <a href="${listingEditUrl}" style="display:inline-block;background:#111827;color:#fff !important;padding:12px 18px;border-radius:10px;text-decoration:none;font-weight:600;font-size:14px;">Renouveler</a>
        <a href="${boostUrl}" style="display:inline-block;background:#0a7ea4;color:#fff !important;padding:12px 18px;border-radius:10px;text-decoration:none;font-weight:600;font-size:14px;">Booster</a>
      </div>
      <p style="margin:0 0 6px;color:#475569;font-size:14px;line-height:1.6;">Renouvelez pour prolonger la durée de votre publication et gardez-la visible auprès des acheteurs actifs.</p>
      <p style="margin:0;color:#475569;font-size:14px;line-height:1.6;">Le boost peut vous aider à gagner en visibilité au moment où votre annonce commence à ralentir.</p>
    `,
  });

  return sendMail({ to, subject: payload.subject, html: payload.html });
}

async function sendListingExpiredEmail(to, prenom, details = {}, recipientUserId) {
  const prefs = recipientUserId ? await ensureNotificationPreferences(recipientUserId) : null;
  if (prefs && prefs.email_listing_expired === false) return null;

  const unsubscribeUrl = recipientUserId ? await notificationUnsubscribeUrl(recipientUserId, 'listing_expired') : null;

  const payload = buildListingEmail({
    prenom,
    subject: '[Kalico] Votre annonce est expirée',
    headline: 'Annonce expirée',
    intro: `Votre annonce <strong>${escapeHtml(details.annonceTitle || 'Kalico')}</strong> vient d’arriver à expiration.`,
    listingTitle: details.annonceTitle || 'Annonce',
    listingMeta: 'Vous pouvez la republier ou la réactiver depuis votre espace annonces.',
    ctaLabel: 'Réactiver mon annonce',
    ctaUrl: details.annonceId ? `${BASE_URL()}/annonces/${details.annonceId}/edit` : `${BASE_URL()}/parametres/notifications`,
    unsubscribeUrl,
    unsubscribeLabel: 'Ne plus recevoir les emails d’expiration',
  });

  return sendMail({ to, subject: payload.subject, html: payload.html });
}

function buildNewsletterItemsHtml(items = []) {
  return items.slice(0, 6).map((item) => `
    <div style="border:1px solid #e5e7eb;border-radius:14px;padding:14px 16px;margin:0 0 12px;background:#f8fafc;">
      <p style="margin:0 0 4px;font-size:12px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#0a7ea4;">${escapeHtml(item.type || 'Annonce')}</p>
      <p style="margin:0 0 4px;font-size:16px;font-weight:700;color:#0f172a;">${escapeHtml(item.title || 'Publication locale')}</p>
      <p style="margin:0;color:#475569;font-size:14px;">${escapeHtml(item.description || item.summary || '')}</p>
      <p style="margin:6px 0 0;color:#64748b;font-size:13px;">${escapeHtml(item.meta || '')}</p>
    </div>
  `).join('');
}

async function sendNewsletterEmail(to, prenom, newsletter = {}, recipientUserId = null) {
  const prefs = recipientUserId ? await ensureNotificationPreferences(recipientUserId) : null;
  if (prefs && prefs.email_performance_report === false && prefs.performance_report_frequency === 'never') {
    return null;
  }

  const items = Array.isArray(newsletter.items) ? newsletter.items : [];
  const summary = newsletter.summary || {};
  const unsubscribeUrl = newsletter.unsubscribeUrl || (newsletter.unsubscribeToken
    ? `${BASE_URL()}/newsletter/unsubscribe?token=${newsletter.unsubscribeToken}`
    : `${BASE_URL()}/newsletter/unsubscribe`);

  return sendMail({
    to,
    subject: newsletter.subject || '📰 La newsletter locale Kalico',
    html: baseTemplate(`
      <p>Bonjour ${escapeHtml(prenom)},</p>
      <p>${escapeHtml(newsletter.intro || 'Voici une sélection locale de nouveautés publiées sur Kalico.')}</p>
      ${items.length ? buildNewsletterItemsHtml(items) : '<p>Aucun contenu à afficher pour le moment.</p>'}
      ${summary.total ? `<p style="margin-top:18px;color:#475569;font-size:14px;">${escapeHtml(summary.total)} contenu${summary.total > 1 ? 's' : ''} sélectionné${summary.total > 1 ? 's' : ''} cette semaine.</p>` : ''}
      <a class="btn" href="${newsletter.ctaUrl || `${BASE_URL()}/`}">${escapeHtml(newsletter.ctaLabel || 'Voir sur Kalico')}</a>
      ${buildNotificationFooter({
        manageUrl: `${BASE_URL()}/parametres/notifications`,
        unsubscribeUrl,
        unsubscribeLabel: 'Se désabonner de la newsletter',
      })}
    `),
  });
}

async function sendReviewInviteEmail(to, prenom, details = {}) {
  const link = details.reviewUrl || `${BASE_URL()}/avis/${details.token}`;
  return sendMail({
    to,
    subject: details.subject || 'Votre avis vérifié sur Kalico',
    html: baseTemplate(`
      <p>Bonjour ${escapeHtml(prenom)},</p>
      <p>Merci pour votre échange. Vous pouvez maintenant partager votre avis vérifié sur <strong>${escapeHtml(details.proName || 'ce professionnel')}</strong>.</p>
      <a class="btn" href="${link}">Laisser un avis</a>
      <p style="color:#6b7280;font-size:13px;">Ce lien est personnel et peut expirer après un certain délai.</p>
    `),
  });
}

function buildRideSummary(details = {}) {
  const departure = escapeHtml(details.departure || 'Départ');
  const destination = escapeHtml(details.destination || 'Destination');
  const date = escapeHtml(details.rideDate || details.ride_date || 'Date libre');
  const time = escapeHtml(String(details.rideTime || details.ride_time || '').slice(0, 5) || 'Heure libre');
  const driver = escapeHtml(details.driverPrenom || details.driver_prenom || 'Conducteur local');
  const seats = Number(details.seats || 1);
  const priceXpf = Number(details.priceXpf || details.price_xpf || 0);

  return `
    <div style="border:1px solid #e5e7eb;border-radius:14px;padding:16px 18px;margin:18px 0;background:#f8fafc;">
      <p style="margin:0 0 8px;font-size:12px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#64748b;">Trajet</p>
      <p style="margin:0;font-size:18px;font-weight:700;color:#0f172a;">${departure} → ${destination}</p>
      <p style="margin:6px 0 0;color:#475569;font-size:14px;">${date} · ${time} · ${driver}</p>
      <p style="margin:6px 0 0;color:#475569;font-size:14px;">${seats} place${seats > 1 ? 's' : ''} · ${priceXpf.toLocaleString('fr-FR')} XPF / place</p>
    </div>
  `;
}

function buildBookingSummary(details = {}) {
  const proName = escapeHtml(details.proName || details.pro_company_name || 'Professionnel');
  const subject = escapeHtml(details.subject || 'Rendez-vous');
  const location = escapeHtml(details.locationText || details.location_text || 'Lieu à confirmer');
  const dateLabel = escapeHtml(details.slotLabel || details.when || 'Créneau à venir');
  const commune = escapeHtml(details.commune || details.proCommune || '');

  return `
    <div style="border:1px solid #e5e7eb;border-radius:14px;padding:16px 18px;margin:18px 0;background:#f8fafc;">
      <p style="margin:0 0 8px;font-size:12px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#64748b;">Rendez-vous</p>
      <p style="margin:0;font-size:18px;font-weight:700;color:#0f172a;">${subject}</p>
      <p style="margin:6px 0 0;color:#475569;font-size:14px;">${dateLabel}</p>
      <p style="margin:6px 0 0;color:#475569;font-size:14px;">${proName}${commune ? ` · ${commune}` : ''}</p>
      <p style="margin:6px 0 0;color:#475569;font-size:14px;">${location}</p>
    </div>
  `;
}

async function sendRideAutoBookingPassengerEmail(to, prenom, details = {}, recipientUserId) {
  const link = `${BASE_URL()}/covoiturage/reservations`;
  return sendMail({
    to,
    subject: `✅ Place réservée — ${details.departure || 'Trajet'} → ${details.destination || 'Destination'}`,
    html: baseTemplate(`
      <p>Bonjour ${escapeHtml(prenom)},</p>
      <p>Votre place est confirmée !</p>
      ${buildRideSummary(details)}
      <a class="btn" href="${link}">Voir mes réservations</a>
      <p>Retrouvez les détails de ce trajet sur Kalico.</p>
    `),
  });
}

async function sendRideAutoBookingDriverEmail(to, prenom, details = {}, recipientUserId) {
  const link = `${BASE_URL()}/covoiturage/reservations`;
  return sendMail({
    to,
    subject: `🚗 Nouvelle réservation — ${details.departure || 'Trajet'} → ${details.destination || 'Destination'}`,
    html: baseTemplate(`
      <p>Bonjour ${escapeHtml(prenom)},</p>
      <p>Une place vient d’être réservée automatiquement sur votre trajet.</p>
      ${buildRideSummary(details)}
      <a class="btn" href="${link}">Voir mes réservations</a>
      <p>Le passager a reçu sa confirmation immédiatement.</p>
    `),
  });
}

async function sendRideManualRequestEmail(to, prenom, details = {}, recipientUserId) {
  const link = `${BASE_URL()}/covoiturage/reservations`;
  return sendMail({
    to,
    subject: '🔔 Nouvelle demande de réservation',
    html: baseTemplate(`
      <p>Bonjour ${escapeHtml(prenom)},</p>
      <p>${escapeHtml(details.passengerPrenom || 'Un passager')} souhaite rejoindre votre trajet.</p>
      ${buildRideSummary(details)}
      <p>Vous avez 24h pour accepter ou refuser.</p>
      <a class="btn" href="${link}">Voir la demande</a>
    `),
  });
}

async function sendRideBookingAcceptedPassengerEmail(to, prenom, details = {}, recipientUserId) {
  const link = `${BASE_URL()}/covoiturage/reservations`;
  return sendMail({
    to,
    subject: '🎉 Réservation acceptée !',
    html: baseTemplate(`
      <p>Bonjour ${escapeHtml(prenom)},</p>
      <p>${escapeHtml(details.driverPrenom || 'Le conducteur')} a accepté votre demande !</p>
      ${buildRideSummary(details)}
      <a class="btn" href="${link}">Voir les détails</a>
    `),
  });
}

async function sendRideBookingAcceptedDriverEmail(to, prenom, details = {}, recipientUserId) {
  const link = `${BASE_URL()}/covoiturage/reservations`;
  return sendMail({
    to,
    subject: '✅ Réservation confirmée',
    html: baseTemplate(`
      <p>Bonjour ${escapeHtml(prenom)},</p>
      <p>Vous avez accepté la réservation de ${escapeHtml(details.passengerPrenom || 'ce passager')}.</p>
      ${buildRideSummary(details)}
      <a class="btn" href="${link}">Voir mes réservations</a>
    `),
  });
}

async function sendRideReviewReminderEmail(to, prenom, details = {}, recipientUserId) {
  const link = details.reviewUrl || `${BASE_URL()}/covoiturage/reservations${details.bookingId ? `?review_booking=${encodeURIComponent(String(details.bookingId))}` : ''}`;
  return sendMail({
    to,
    subject: `✍️ Notez votre conducteur — ${details.departure || 'Trajet'} → ${details.destination || 'Destination'}`,
    html: baseTemplate(`
      <p>Bonjour ${escapeHtml(prenom)},</p>
      <p>Votre trajet est terminé. Partagez votre avis pour aider la communauté à voyager en confiance.</p>
      ${buildRideSummary(details)}
      <p>Il ne faut qu'une minute pour noter votre conducteur.</p>
      <a class="btn" href="${link}">Noter mon conducteur</a>
      <p style="color:#6b7280;font-size:13px;">Votre retour aide les autres passagers à réserver en toute confiance.</p>
    `),
  });
}

async function sendProBookingReminderEmail(to, prenom, details = {}, recipientUserId) {
  const reminderLabel = escapeHtml(details.reminderLabel || 'Rappel de rendez-vous');
  const bookingUrl = details.bookingUrl
    || (details.bookingId
      ? `${BASE_URL()}/mes-rdv/${encodeURIComponent(String(details.bookingId))}${details.bookingAccessToken ? `#token=${encodeURIComponent(String(details.bookingAccessToken))}` : ''}`
      : `${BASE_URL()}/mes-rdv`);
  return sendMail({
    to,
    subject: `${reminderLabel} — ${details.subject || 'Votre rendez-vous'}`,
    html: baseTemplate(`
      <p>Bonjour ${escapeHtml(prenom)},</p>
      <p>Votre rendez-vous approche. Voici un rappel pour vous organiser et, si besoin, ouvrir la conversation avant le jour J.</p>
      ${buildBookingSummary(details)}
      <p style="margin:0 0 16px;color:#475569;font-size:14px;line-height:1.6;">
        Pensez à vérifier vos disponibilités, vos documents et le lieu du rendez-vous pour arriver prêt le jour J.
      </p>
      <a class="btn" href="${bookingUrl}">Voir mes rendez-vous</a>
      <p style="color:#6b7280;font-size:13px;">Vous pouvez aussi suivre l&apos;échange dans la messagerie Kalico si besoin.</p>
    `),
  });
}

function formatEventDateTime(eventDate, eventTime) {
  const date = eventDate ? new Date(eventDate) : null;
  const validDate = date && !Number.isNaN(date.getTime());
  return {
    dateLabel: validDate
      ? new Intl.DateTimeFormat('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(date)
      : 'Date à confirmer',
    timeLabel: String(eventTime || '').trim().slice(0, 5) || 'Heure à confirmer',
  };
}

async function loadTicketEmailEvent(order, tickets = []) {
  const eventId = Number(order?.event_id || tickets[0]?.event_id || 0);
  if (!eventId) return null;

  const { rows } = await query(
    `SELECT e.id, e.title, e.event_date, e.event_time, e.venue_name, e.venue_address,
            c.name AS commune_name, e.cover_image_url
       FROM events e
       LEFT JOIN communes c ON c.id = e.commune_id
      WHERE e.id = $1
      LIMIT 1`,
    [eventId]
  );

  return rows[0] || null;
}

async function buildTicketCardHtml(ticket, index) {
  const holderName = ticket.holder_name || ticket.buyer_name || ticket.buyer || ticket.order_buyer_name || 'Porteur du billet';
  const ticketType = ticket.ticket_type_name || ticket.ticketTypeName || 'Billet';
  const priceXpf = Number(ticket.ticket_price_xpf ?? ticket.price_xpf ?? 0);
  const token = String(ticket.token || '').trim();
  const truncatedToken = token.length > 12 ? `${token.slice(0, 12)}…` : token;
  const qrData = ticket.qr_code_data || ticket.qr_code_base64 || (token ? await generateQrCode(token) : '');
  const ticketUrl = token ? `${BASE_URL()}/scan/${encodeURIComponent(token)}` : '';
  const qrMatch = String(qrData).match(/^data:image\/png;base64,(.+)$/i);
  const qrCid = `ticket-qr-${Number(ticket.id) || index + 1}@kalico.nc`;
  const attachment = qrMatch ? {
    filename: `billet-${index + 1}-qr.png`,
    content: Buffer.from(qrMatch[1], 'base64'),
    contentType: 'image/png',
    contentDisposition: 'inline',
    cid: qrCid,
  } : null;

  return {
    ticketUrl,
    attachment,
    html: `
    <div style="border:1px solid #e5e7eb;border-radius:18px;padding:18px;margin:0 0 14px;background:#ffffff;">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;">
        <p style="margin:0;font-size:14px;font-weight:800;color:#0f172a;">Billet ${index + 1}</p>
        <span style="display:inline-block;border-radius:999px;background:#e0f2fe;color:#0369a1;padding:6px 10px;font-size:12px;font-weight:700;">${escapeHtml(ticketType)}</span>
      </div>
      <p style="margin:10px 0 0;color:#475569;font-size:14px;"><strong>Porteur :</strong> ${escapeHtml(holderName)}</p>
      <p style="margin:6px 0 0;color:#475569;font-size:14px;"><strong>Prix :</strong> ${priceXpf > 0 ? `${priceXpf.toLocaleString('fr-FR')} XPF` : 'Gratuit'}</p>
      ${attachment ? `<img src="cid:${qrCid}" alt="QR code du billet" width="168" height="168" style="width:168px;height:168px;border-radius:20px;border:1px solid #e5e7eb;display:block;margin:16px auto 12px;object-fit:contain;background:#fff;" />` : ''}
      ${ticketUrl ? `<p style="margin:0;color:#64748b;font-size:13px;text-align:center;">Si le QR code ne s’affiche pas, <a href="${ticketUrl}" style="color:#0A7EA4;font-weight:700;">ouvrez le billet</a>.</p>` : ''}
      <p style="margin:12px 0 0;color:#475569;font-size:14px;text-align:center;"><strong>Billet n°</strong> ${escapeHtml(truncatedToken)}</p>
    </div>
  `,
  };
}

async function sendTicketEmail(order, tickets = []) {
  const buyerEmail = order?.buyer_email || order?.buyerEmail || order?.email || null;
  if (!buyerEmail) return null;

  const eventTitle = escapeHtml(order?.event_title || order?.eventTitle || tickets[0]?.event_title || order?.title || 'Votre événement');
  const ticketCards = tickets.slice(0, 12).map((ticket, index) => `
    <div style="border:1px solid #e5e7eb;border-radius:14px;padding:14px 16px;margin:0 0 10px;background:#f8fafc;">
      <p style="margin:0;font-weight:700;color:#0f172a;">Billet ${index + 1}</p>
      <p style="margin:6px 0 0;color:#475569;font-size:14px;">Token : <strong>${escapeHtml(ticket.token)}</strong></p>
      ${ticket.qr_code_url ? `<p style="margin:6px 0 0;color:#475569;font-size:14px;">QR : <a href="${escapeHtml(ticket.qr_code_url)}">${escapeHtml(ticket.qr_code_url)}</a></p>` : ''}
    </div>
  `).join('');

  return sendMail({
    to: buyerEmail,
    subject: `Vos billets Kalico — ${eventTitle}`,
    html: baseTemplate(`
      <p>Bonjour ${escapeHtml(order?.buyer_name || order?.buyerName || 'Participant')},</p>
      <p>Votre commande pour <strong>${eventTitle}</strong> est confirmée.</p>
      <div style="border:1px solid #e5e7eb;border-radius:14px;padding:16px 18px;margin:18px 0;background:#f8fafc;">
        <p style="margin:0 0 8px;font-size:12px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#64748b;">Commande</p>
        <p style="margin:0;font-size:18px;font-weight:700;color:#0f172a;">${escapeHtml(String(order?.id || ''))}</p>
        <p style="margin:6px 0 0;color:#475569;font-size:14px;">Total : ${Number(order?.total_xpf || 0).toLocaleString('fr-FR')} XPF</p>
      </div>
      ${ticketCards}
      <p>Présentez ce QR code à l’entrée. En cas de contrôle, l’équipe pourra le scanner depuis l’URL de validation Kalico.</p>
    `),
  });
}

async function sendTicketEmailV2(order, tickets = []) {
  const buyerEmail = order?.buyer_email || order?.buyerEmail || order?.email || null;
  if (!buyerEmail) return null;

  const event = await loadTicketEmailEvent(order, tickets).catch(() => null);
  const eventTitleRaw = event?.title || order?.event_title || order?.eventTitle || tickets[0]?.event_title || order?.title || 'Votre événement';
  const eventTitle = escapeHtml(eventTitleRaw);
  const { dateLabel, timeLabel } = formatEventDateTime(event?.event_date || order?.event_date, event?.event_time || order?.event_time);
  const venueName = escapeHtml(event?.venue_name || order?.venue_name || 'Lieu à confirmer');
  const venueAddress = escapeHtml(event?.venue_address || order?.venue_address || '');
  const communeName = escapeHtml(event?.commune_name || order?.commune_name || '');
  const eventUrl = `${BASE_URL()}/evenements/${encodeURIComponent(String(event?.id || order?.event_id || tickets[0]?.event_id || ''))}`;
  const paymentOnsite = order?.payment_method === 'onsite';

  const ticketCards = [];
  for (const [index, ticket] of tickets.slice(0, 12).entries()) {
    ticketCards.push(await buildTicketCardHtml(ticket, index));
  }

  const logoCid = 'kalico-logo@kalico.nc';
  const attachments = [
    {
      filename: 'kalico-email.png',
      path: path.join(__dirname, '..', 'emails', 'assets', 'kalico-email.png'),
      contentType: 'image/png',
      contentDisposition: 'inline',
      cid: logoCid,
    },
    ...ticketCards.map((card) => card.attachment).filter(Boolean),
  ];
  const buyerName = order?.buyer_name || order?.buyerName || 'Participant';
  const plainText = [
    'Kalico — Nouvelle-Calédonie',
    '',
    paymentOnsite ? 'Votre réservation est confirmée !' : 'Votre commande est confirmée !',
    `Bonjour ${buyerName},`,
    '',
    `Événement : ${eventTitleRaw}`,
    `Date : ${dateLabel} à ${timeLabel}`,
    `Lieu : ${[event?.venue_name || order?.venue_name || 'Lieu à confirmer', event?.commune_name || order?.commune_name].filter(Boolean).join(' · ')}`,
    ...(paymentOnsite ? [`Paiement sur place : ${Number(order?.total_xpf || 0).toLocaleString('fr-FR')} XPF restent à régler auprès de l’organisateur.`, ''] : []),
    ...tickets.slice(0, 12).flatMap((ticket, index) => {
      const card = ticketCards[index];
      const priceXpf = Number(ticket.ticket_price_xpf ?? ticket.price_xpf ?? 0);
      return [
        `Billet ${index + 1} — ${ticket.ticket_type_name || ticket.ticketTypeName || 'Billet'}`,
        `Porteur : ${ticket.holder_name || ticket.buyer_name || ticket.buyer || ticket.order_buyer_name || 'Porteur du billet'}`,
        `Prix : ${priceXpf > 0 ? `${priceXpf.toLocaleString('fr-FR')} XPF` : 'Gratuit'}`,
        ...(card?.ticketUrl ? [`Ouvrir le billet et son QR code : ${card.ticketUrl}`] : []),
        '',
      ];
    }),
    'Chaque billet est nominatif et à usage unique.',
    `Voir la page de l’événement : ${eventUrl}`,
  ].join('\n');

  return sendMail({
    to: buyerEmail,
    subject: `🎟️ Vos billets — ${String(eventTitleRaw)}`,
    text: plainText,
    attachments,
    html: baseTemplate(`
      <p style="font-size:18px;font-weight:800;color:#0f172a;margin:0 0 8px;">${paymentOnsite ? 'Votre réservation est confirmée !' : 'Votre commande est confirmée !'}</p>
      <p>Bonjour ${escapeHtml(buyerName)},</p>
      <p>Nous vous remercions pour votre réservation sur Kalico. Voici le récapitulatif de vos billets.</p>
      ${paymentOnsite ? `<div style="border:1px solid #f59e0b;border-radius:16px;padding:14px 16px;margin:16px 0;background:#fffbeb;color:#92400e;"><strong>Paiement sur place :</strong> ${Number(order?.total_xpf || 0).toLocaleString('fr-FR')} XPF restent à régler directement auprès de l’organisateur.</div>` : ''}

      <div style="border:1px solid #e5e7eb;border-radius:18px;padding:18px;margin:18px 0;background:linear-gradient(135deg,#f8fafc,#ffffff);">
        <p style="margin:0 0 8px;font-size:12px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#64748b;">Détails événement</p>
        <p style="margin:0;font-size:20px;font-weight:800;color:#0f172a;">${eventTitle}</p>
        <p style="margin:8px 0 0;color:#475569;font-size:14px;">${escapeHtml(dateLabel)} · ${escapeHtml(timeLabel)}</p>
        <p style="margin:6px 0 0;color:#475569;font-size:14px;">${venueName}${communeName ? ` · ${communeName}` : ''}</p>
        ${venueAddress ? `<p style="margin:6px 0 0;color:#64748b;font-size:13px;">${venueAddress}</p>` : ''}
      </div>

      ${ticketCards.map((card) => card.html).join('')}

      <div style="margin-top:16px;padding:16px 18px;border-radius:16px;background:#f8fafc;border:1px solid #e5e7eb;">
        <p style="margin:0;color:#0f172a;font-size:14px;line-height:1.7;">
          Présentez ce QR Code à l’entrée.<br>
          Chaque billet est nominatif et à usage unique.
        </p>
        <p style="margin:12px 0 0;"><a href="${eventUrl}" style="color:#0A7EA4;font-weight:700;text-decoration:none;">Voir la page de l’événement</a></p>
      </div>
    `, { logoSrc: `cid:${logoCid}` }),
  });
}

module.exports = {
  sendMail,
  sendResetEmail,
  sendWelcomeEmail,
  sendVerificationEmail,
  sendAlertEmail,
  sendNewMessageEmail,
  sendBoostActivatedEmail,
  sendOfferReceivedEmail,
  sendListingExpiringEmail,
  sendListingExpiredEmail,
  sendNewsletterEmail,
  sendReviewInviteEmail,
  sendRideAutoBookingPassengerEmail,
  sendRideAutoBookingDriverEmail,
  sendRideManualRequestEmail,
  sendRideBookingAcceptedPassengerEmail,
  sendRideBookingAcceptedDriverEmail,
  sendRideReviewReminderEmail,
  sendProBookingReminderEmail,
  sendTicketEmail: sendTicketEmailV2,
  sendPerformanceReportEmail,
};
