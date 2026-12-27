'use strict';

// ============================================================
//  Kalico Backend — Test runner
//  Usage : node src/tests/run.js
// ============================================================

const SUITES = [
  './security/logSanitization.test',
  './security/clientIp.test',
  './turnstile.test',
  './security/internalFrontendRequest.test',
  './security/adminApiToken.test',
  './security/productionTlsConfig.test',
  './security/backupCompleteness.test',
  './security/containerReproducibility.test',
  './security/optionalProductionIntegrations.test',
  './security/uploadCachePolicy.test',
  './apiRequestWindow.test',
  './reviewReportService.test',
  './reviewCreationPolicy.test',
  './reviewTokenService.test',
  './quoteShareTokenService.test',
  './proQuoteService.test',
  './proQuoteRoutesContract.test',
  './bookingAccessTokenService.test',
  './unsubscribeTokens.test',
  './authenticationFailClosed.test',
  './optionalAuthBanPolicy.test',
  './websocketBanEnforcement.test',
  './conversationTypingAccess.test',
  './conversationReadAccess.test',
  './conversationOffersAccess.test',
  './conversationMessageAccess.test',
  './messageEmailOutboxService.test',
  './eventPublicationRules.test',
  './eventPublicationCreation.test',
  './eventOwnerListing.test',
  './eventOwnerDeletion.test',
  './eventOwnerManagement.test',
  './eventOrganizerMessaging.test',
  './eventReservationCreation.test',
  './bonPlanCatalogPersistence.test',
  './health.test',
  './validate.test',
  './bonPlansFreePublication.contract.test',
  './publicationLifecycleConsistency.test',
  './jwt.test',
  './auth.middleware.test',
  './email.service.test',
  './eventTicketQrUx.contract.test',
  './authAccountService.test',
  './authSessionService.test',
  './authSessionBoundary.test',
  './accountDeletionService.test',
  './proEntitlementBoundary.test',
  './proPublicProjectionBoundary.test',
  './commercialQuotaService.test',
  './personalAccountRoutes.test',
  './listingVisibilityBoundary.test',
  './listingStatusPolicy.test',
  './listingsQuery.test',
  './platformStats.route.test',
  './antiScamFailClosed.test',
  './rideManualAcceptanceCapacity.test',
  './proBookingStateService.test',
  './fretStateTransitions.test',
  './fretAfterCommitEffects.test',
  './fretExpiration.test',
  './trocStateTransitions.test',
  './trocBilateralCompletion.test',
  './proEntitlementService.test',
  './proRenewalGraceService.test',
  './companyIdentityService.test',
  './companyTrialService.test',
  './migrationRunner.test',
  './auth.route.test',
  './adminUserActionService.test',
  './adminModerationActionService.test',
  './adminUserDetailContract.test',
  './adminLegacyMutationSurface.test',
  './legacyAdminUnavailable.test',
  './csrf.test',
  './legal.route.test',
  './phoneOtpEmail.test',
  './phone.route.test',
  './alert.route.test',
  './jobRuntime.test',
  './scheduler.test',
  './timePolicy.test',
  './redisAvailabilityPolicy.test',
  './workerHealthService.test',
  './runtimeConfig.test',
  './push.service.test',
  './payment.route.test',
  './paymentCatalog.test',
  './providerReferenceScope.test',
  './subscriptionOfferBoundary.test',
  './subscriptionEntitlementWrites.test',
  './trocService.test',
  './eventTicketAccess.test',
  './eventPublicationAccess.test',
  './eventTicketPaymentIntegrity.test',
  './paymentWebhookRuntime.test',
  './paymentWebhookReceipt.test',
  './stripeRefundAtomicity.test',
  './eventTicketTransaction.test',
  './ticketEmailOutbox.test',
  './campaignActivation.test',
  './campaignPublicConfig.test',
  './campaignStateTransitions.test',
  './campaignQueuePayment.test',
  './campaignRefund.test',
  './campaignNotificationOutbox.test',
];

async function run() {
  const { flushTests } = require('./helpers');
  console.log('\n🧪 Kalico Backend — Suite de tests\n' + '─'.repeat(48));
  const start = Date.now();

  const promises = [];

  for (const suite of SUITES) {
    try {
      const mod = require(suite);
      if (mod && typeof mod.then === 'function') promises.push(mod);
    } catch (err) {
      console.error(`\n  ✗ Impossible de charger ${suite}: ${err.message}`);
      process.exitCode = 1;
    }
  }

  if (promises.length > 0) {
    await Promise.all(promises);
  }

  await flushTests();

  const elapsed = ((Date.now() - start) / 1000).toFixed(2);
  const failed  = process.exitCode === 1;
  console.log('\n' + '─'.repeat(48));
  console.log(failed
    ? `\n❌ Certains tests ont échoué — ${elapsed}s\n`
    : `\n✅ Tous les tests sont passés — ${elapsed}s\n`
  );

  if (failed) process.exit(1);
}

run().catch((err) => {
  console.error('Runner error:', err);
  process.exit(1);
});
