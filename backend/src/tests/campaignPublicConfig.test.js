'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { describe, it, makeReq, makeRes, assertStatus } = require('./helpers');
const {
  CAMPAIGN_PRICE_TABLE,
  CAMPAIGN_LIMITS,
  getPublicCampaignConfig,
} = require('../services/campaignsService');

const root = path.resolve(__dirname, '..', '..', '..');
const routeSource = fs.readFileSync(path.join(root, 'backend/src/routes/campaigns.route.js'), 'utf8');
const { isProAdvertisingEnabled } = require('../config/features');

function invoke(router, req) {
  const res = makeRes();
  return new Promise((resolve, reject) => {
    const originalJson = res.json.bind(res);
    res.json = (payload) => {
      originalJson(payload);
      resolve(res);
      return res;
    };
    router.handle(req, res, (err) => {
      if (err) reject(err);
      else resolve(res);
    });
  });
}

describe('campaign public config', () => {
  it('désactive la publicité professionnelle par défaut', () => {
    const previous = process.env.PRO_ADVERTISING_ENABLED;
    delete process.env.PRO_ADVERTISING_ENABLED;
    assert.strictEqual(isProAdvertisingEnabled(), false);
    process.env.PRO_ADVERTISING_ENABLED = 'true';
    assert.strictEqual(isProAdvertisingEnabled(), true);
    if (previous === undefined) delete process.env.PRO_ADVERTISING_ENABLED;
    else process.env.PRO_ADVERTISING_ENABLED = previous;
  });

  it('projette les trois formats depuis les sources tarifaires serveur', () => {
    const config = getPublicCampaignConfig();

    assert.strictEqual(config.currency, 'XPF');
    assert.deepStrictEqual(config.formats.map((format) => format.type), ['bon_plan', 'banner', 'popup']);
    assert.deepStrictEqual(
      config.formats.map((format) => format.concurrent_capacity),
      [CAMPAIGN_LIMITS.bon_plan, CAMPAIGN_LIMITS.banner, CAMPAIGN_LIMITS.popup]
    );

    const bonPlan = config.formats[0];
    assert.deepStrictEqual(
      bonPlan.pricing_options.filter((option) => option.pricing_mode === 'one_shot'),
      Object.entries(CAMPAIGN_PRICE_TABLE.bon_plan.one_shot).map(([durationDays, priceXpf]) => ({
        pricing_mode: 'one_shot',
        duration_days: Number(durationDays),
        price_xpf: priceXpf,
      }))
    );
    assert.deepStrictEqual(
      bonPlan.pricing_options.filter((option) => option.pricing_mode === 'monthly'),
      Object.entries(CAMPAIGN_PRICE_TABLE.bon_plan.monthly).map(([pricingPlan, priceXpf]) => ({
        pricing_mode: 'monthly',
        pricing_plan: pricingPlan,
        duration_days: 30,
        price_xpf: priceXpf,
      }))
    );
  });

  it('retourne une nouvelle projection à chaque appel', () => {
    const first = getPublicCampaignConfig();
    first.formats[0].pricing_options[0].price_xpf = 0;
    const second = getPublicCampaignConfig();

    assert.strictEqual(second.formats[0].pricing_options[0].price_xpf, CAMPAIGN_PRICE_TABLE.bon_plan.one_shot[3]);
  });

  it('expose la route publique avant les routes de campagne dynamiques', async () => {
    const publicIndex = routeSource.indexOf("router.get('/public/config'");
    const dynamicIndex = routeSource.indexOf("router.post('/:id/pause'");
    assert.ok(publicIndex > 0 && publicIndex < dynamicIndex);

    const router = require('../routes/campaigns.route');
    const previous = process.env.PRO_ADVERTISING_ENABLED;
    try {
      process.env.PRO_ADVERTISING_ENABLED = 'false';
      const res = await invoke(router, makeReq({ method: 'GET', url: '/public/config' }));
      assertStatus(res, 200);
      assert.deepStrictEqual(res._payload.data, { enabled: false });
      process.env.PRO_ADVERTISING_ENABLED = 'true';
      const enabled = await invoke(router, makeReq({ method: 'GET', url: '/public/config' }));
      assert.deepStrictEqual(enabled._payload.data, { enabled: true, ...getPublicCampaignConfig() });
    } finally {
      if (previous === undefined) delete process.env.PRO_ADVERTISING_ENABLED;
      else process.env.PRO_ADVERTISING_ENABLED = previous;
    }
  });

  it('refuse la création de campagne quand le lancement gratuit est actif', async () => {
    const previous = process.env.PRO_ADVERTISING_ENABLED;
    delete process.env.PRO_ADVERTISING_ENABLED;
    const router = require('../routes/campaigns.route');
    const res = await invoke(router, makeReq({ method: 'POST', url: '/', body: {} }));
    assertStatus(res, 404);
    if (previous === undefined) delete process.env.PRO_ADVERTISING_ENABLED;
    else process.env.PRO_ADVERTISING_ENABLED = previous;
  });
});
