'use strict';

// ── Routes RGPD — Droits des utilisateurs ─────────────────────────────
// Art. 17 : droit à l'effacement (suppression compte)
// Art. 20 : droit à la portabilité (export données)
// Art. 15 : droit d'accès (log des accès aux données)

const express = require('express');
const { query, withTransaction } = require('../config/database');
const { authenticate } = require('../middleware/auth');
const { verifyCsrf } = require('../middleware/csrf');
const archiver = require('archiver');
const bcrypt = require('bcryptjs');

const router = express.Router();
router.use(authenticate);

// ── POST /api/rgpd/supprimer-compte ───────────────────────────────
// Art. 17 — Droit à l'effacement
// Soft delete + anonymisation des données personnelles sous 30 jours

router.post('/supprimer-compte', verifyCsrf, async (req, res) => {
  const { confirmation, password } = req.body;
  const userId = req.user.id;

  if (confirmation !== 'SUPPRIMER MON COMPTE') {
    return res.status(400).json({
      error: 'Confirmation incorrecte. Tapez exactement : SUPPRIMER MON COMPTE',
    });
  }

  try {
    await withTransaction(async (client) => {
      // 1. Vérifier le mot de passe si compte email (pas social)
      if (password) {
        const userRes = await client.query(
          `SELECT password_hash FROM users WHERE id = $1`, [userId]
        );
        const valid = await bcrypt.compare(password, userRes.rows[0]?.password_hash ?? '');
        if (!valid) throw new Error('Mot de passe incorrect');
      }

      // 2. Anonymiser toutes les données personnelles (RGPD : pseudonymisation)
      await client.query(`
        UPDATE users SET
          email              = 'deleted_' || id || '@kalico.supprime',
          password_hash      = NULL,
          prenom             = 'Utilisateur',
          nom                = 'Supprimé',
          telephone          = NULL,
          phone_verified     = FALSE,
          avatar_url         = NULL,
          bio                = NULL,
          google_id          = NULL,
          apple_id           = NULL,
          account_type       = 'personal',
          is_pro             = FALSE,
          pro_plan           = NULL,
          pro_expires_at     = NULL,
          pro_verified       = FALSE,
          pro_verified_at    = NULL,
          pro_company_name   = NULL,
          pro_category       = NULL,
          pro_description    = NULL,
          pro_logo_url       = NULL,
          pro_banner_url     = NULL,
          pro_website        = NULL,
          pro_phone          = NULL,
          pro_hours          = NULL,
          pro_commune        = NULL,
          pro_siret          = NULL,
          pro_referral_code  = NULL,
          pro_quote_template = '{}'::jsonb,
          stripe_customer_id = NULL,
          commune_id         = NULL,
          deleted_at         = NOW(),
          updated_at         = NOW()
        WHERE id = $1`, [userId]
      );

      // 3. Dépublier toutes les annonces actives
      await client.query(`
        UPDATE annonces SET status = 'deleted', updated_at = NOW()
        WHERE user_id = $1 AND status NOT IN ('deleted', 'sold')`, [userId]
      );

      // 4. Supprimer les tokens push (ne plus notifier)
      await client.query(`DELETE FROM push_tokens WHERE user_id = $1`, [userId]);
      await client.query(`DELETE FROM refresh_tokens WHERE user_id = $1`, [userId]);
      await client.query(`DELETE FROM auth_sessions WHERE user_id = $1`, [userId]);
      await client.query(`DELETE FROM password_reset_tokens WHERE user_id = $1`, [userId]);
      await client.query(`DELETE FROM email_verification_tokens WHERE user_id = $1`, [userId]);

      // 5. Supprimer les alertes de recherche
      await client.query(`DELETE FROM search_alerts WHERE user_id = $1`, [userId]);

      // 5bis. Supprimer les notifications in-app et préférences de notification
      await client.query(`DELETE FROM notifications WHERE user_id = $1`, [userId]);
      await client.query(`DELETE FROM notification_preferences WHERE user_id = $1`, [userId]);

      // 5ter. Supprimer les événements analytics first-party associés
      await client.query(`DELETE FROM analytics_events WHERE user_id = $1`, [userId]);

      // 6. Archiver les messages (garder pour l'autre partie, anonymiser l'expéditeur)
      await client.query(`
        UPDATE messages
           SET sender_id = NULL,
               content = '[Message supprimé]',
               photo_url = NULL,
               attachment_url = NULL,
               attachment_name = NULL,
               attachment_mime_type = NULL,
               attachment_size_bytes = NULL
         WHERE sender_id = $1`, [userId]
      );

      // 7. Logger la suppression pour la traçabilité
      await client.query(`
        INSERT INTO rgpd_logs (user_id, action, ip_address, created_at)
        VALUES ($1, 'account_deleted', $2, NOW())`,
        [userId, req.ip]
      );
    });

    res.json({
      success: true,
      message: 'Votre compte a été supprimé. Vos données personnelles seront effacées définitivement sous 30 jours.',
    });
  } catch (err) {
    if (err.message === 'Mot de passe incorrect') {
      return res.status(401).json({ error: 'Mot de passe incorrect' });
    }
    console.error('[rgpd] Erreur suppression:', err);
    res.status(500).json({ error: 'Erreur lors de la suppression du compte' });
  }
});

// ── GET /api/rgpd/exporter-donnees ───────────────────────────────
// Art. 20 — Droit à la portabilité
// Génère un ZIP contenant toutes les données de l'utilisateur

router.get('/exporter-donnees', async (req, res) => {
  const userId = req.user.id;

  try {
    // Collecter toutes les données
    const [
      userRes,
      annoncesRes,
      messagesRes,
      favorisRes,
      paymentsRes,
      alertsRes,
      notificationsRes,
      notificationPrefsRes,
      proQuoteRequestsRes,
      proQuotesRes,
      proQuoteTemplatesRes,
      quoteRequestsRes,
      quoteRequestOffersRes,
      fretRequestsRes,
      fretOffersRes,
      campaignsRes,
      proDocumentsRes,
      proBookingsRes,
      proAvailabilityRes,
      proAvailabilityExceptionsRes,
    ] =
      await Promise.all([
        query(`SELECT id, email, prenom, nom, telephone, bio, commune_id,
                      is_pro, account_type, pro_category, onboarding_step,
                      COALESCE(tours_seen, '{}'::text[]) AS tours_seen,
                      created_at, updated_at
               FROM users WHERE id = $1`, [userId]),
        query(`SELECT id, titre, description, prix, status, created_at, published_at
               FROM annonces WHERE user_id = $1 ORDER BY created_at DESC`, [userId]),
        query(`SELECT m.content, m.type, m.created_at,
                      CASE WHEN m.sender_id = $1 THEN 'envoyé' ELSE 'reçu' END as direction
               FROM messages m
               JOIN conversations c ON c.id = m.conv_id
               WHERE c.buyer_id = $1 OR c.seller_id = $1
               ORDER BY m.created_at DESC LIMIT 1000`, [userId]),
        query(`SELECT a.titre, a.prix, f.created_at as saved_at
               FROM favoris f JOIN annonces a ON a.id = f.annonce_id
               WHERE f.user_id = $1`, [userId]),
        query(`SELECT type, provider, amount_xpf, status, created_at
               FROM payments WHERE user_id = $1 ORDER BY created_at DESC`, [userId]),
        query(`SELECT label, filters, created_at
               FROM search_alerts WHERE user_id = $1`, [userId]),
        query(`SELECT id, type, title, body, href, is_read, created_at
               FROM notifications WHERE user_id = $1 ORDER BY created_at DESC`, [userId]),
        query(`SELECT *
               FROM notification_preferences WHERE user_id = $1`, [userId]),
        query(`SELECT *
               FROM pro_quote_requests
               WHERE pro_id = $1 OR requester_user_id = $1
               ORDER BY created_at DESC`, [userId]),
        query(`SELECT *
               FROM pro_quotes
               WHERE pro_id = $1 OR requester_user_id = $1
               ORDER BY created_at DESC`, [userId]),
        query(`SELECT *
               FROM pro_quote_templates
               WHERE pro_id = $1
               ORDER BY updated_at DESC`, [userId]),
        query(`SELECT *
               FROM quote_requests
               WHERE author_id = $1
               ORDER BY created_at DESC`, [userId]),
        query(`SELECT o.*
               FROM quote_request_offers o
               JOIN quote_requests qr ON qr.id = o.request_id
               WHERE qr.author_id = $1 OR o.pro_user_id = $1
               ORDER BY o.created_at DESC`, [userId]),
        query(`SELECT *
               FROM delivery_requests
               WHERE author_id = $1
               ORDER BY created_at DESC`, [userId]),
        query(`SELECT o.*
               FROM delivery_offers o
               JOIN delivery_requests fr ON fr.id = o.request_id
               WHERE fr.author_id = $1 OR o.transporter_user_id = $1
               ORDER BY o.created_at DESC`, [userId]),
        query(`SELECT *
               FROM campaigns
               WHERE user_id = $1
               ORDER BY created_at DESC`, [userId]),
        query(`SELECT *
               FROM pro_documents
               WHERE pro_id = $1
               ORDER BY uploaded_at DESC`, [userId]),
        query(`SELECT *
               FROM pro_bookings
               WHERE pro_id = $1 OR requester_user_id = $1
               ORDER BY created_at DESC`, [userId]),
        query(`SELECT *
               FROM pro_availability
               WHERE transporter_id IN (SELECT id FROM pro_transporters WHERE user_id = $1)
               ORDER BY day_of_week, start_time`, [userId]),
        query(`SELECT *
               FROM pro_availability_exceptions
               WHERE transporter_id IN (SELECT id FROM pro_transporters WHERE user_id = $1)
               ORDER BY exception_date DESC`, [userId]),
      ]);

    const exportData = {
      export_date:  new Date().toISOString(),
      export_for:   `Kalico — Export RGPD Art. 20`,
      profil:       userRes.rows[0],
      annonces:     annoncesRes.rows,
      messages:     messagesRes.rows,
      favoris:      favorisRes.rows,
      paiements:    paymentsRes.rows,
      alertes:      alertsRes.rows,
      notifications: notificationsRes.rows,
      notification_preferences: notificationPrefsRes.rows,
      pro_quote_requests: proQuoteRequestsRes.rows,
      pro_quotes: proQuotesRes.rows,
      pro_quote_templates: proQuoteTemplatesRes.rows,
      quote_requests: quoteRequestsRes.rows,
      quote_request_offers: quoteRequestOffersRes.rows,
      fret_requests: fretRequestsRes.rows,
      fret_offers: fretOffersRes.rows,
      campaigns: campaignsRes.rows,
      pro_documents: proDocumentsRes.rows,
      pro_bookings: proBookingsRes.rows,
      pro_availability: proAvailabilityRes.rows,
      pro_availability_exceptions: proAvailabilityExceptionsRes.rows,
    };

    // Logger l'export
    await query(
      `INSERT INTO rgpd_logs (user_id, action, ip_address, created_at)
       VALUES ($1, 'data_exported', $2, NOW())`,
      [userId, req.ip]
    );

    // Envoyer en ZIP avec un JSON lisible
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="kalico-donnees-${userId}-${Date.now()}.zip"`);

    const archive = archiver('zip', { zlib: { level: 9 } });
    archive.pipe(res);

    // Fichier JSON principal
    archive.append(JSON.stringify(exportData, null, 2), { name: 'mes-donnees.json' });

    // README lisible
    archive.append(`# Export de vos données Kalico

Date d'export : ${new Date().toLocaleDateString('fr-FR')}

## Contenu de cet export

- **mes-donnees.json** : toutes vos données au format JSON
  - profil : vos informations personnelles
  - annonces : vos ${exportData.annonces.length} annonce(s)
  - messages : vos ${exportData.messages.length} message(s)
  - favoris : vos ${exportData.favoris.length} favori(s) sauvegardés
  - paiements : votre historique de paiements
  - alertes : vos alertes de recherche
  - notifications : vos notifications in-app
  - devis, appels d'offres, fret, campagnes et données Pro : vos échanges et contenus professionnels

## Vos droits

Conformément au RGPD, vous pouvez :
- Demander la correction de vos données : privacy@kalico.nc
- Demander la suppression de votre compte : depuis Paramètres > Mon compte
- Contacter notre DPO : dpo@kalico.nc

## Contact

Kalico — privacy@kalico.nc
`, { name: 'README.txt' });

    archive.finalize();
  } catch (err) {
    console.error('[rgpd] Erreur export:', err);
    res.status(500).json({ error: 'Erreur lors de la génération de l\'export' });
  }
});

// ── GET /api/rgpd/mes-logs ───────────────────────────────────────
// Art. 15 — Droit d'accès : historique des traitements de données

router.get('/mes-logs', async (req, res) => {
  const { rows } = await query(
    `SELECT action, ip_address, created_at
     FROM rgpd_logs WHERE user_id = $1
     ORDER BY created_at DESC LIMIT 50`,
    [req.user.id]
  );
  res.json({ data: rows });
});

// ── POST /api/rgpd/consentement ─────────────────────────────────
// Enregistrement du consentement cookies

router.post('/consentement', verifyCsrf, async (req, res) => {
  const { analytics, marketing } = req.body;
  await query(
    `INSERT INTO rgpd_consentements (user_id, analytics, marketing, ip_address, created_at)
     VALUES ($1, $2, $3, $4, NOW())
     ON CONFLICT (user_id)
     DO UPDATE SET analytics = $2, marketing = $3, ip_address = $4, created_at = NOW()`,
    [req.user?.id ?? null, !!analytics, !!marketing, req.ip]
  ).catch(() => {});
  res.json({ success: true });
});

module.exports = router;
