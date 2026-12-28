'use strict';

const router = require('express').Router();
const { authenticate, optionalAuth } = require('../middleware/auth');
const { isAuctionsEnabled } = require('../config/features');
const { bid, detail, decide } = require('../services/auctionService');

router.use((req, res, next) => {
  if (!isAuctionsEnabled()) return res.sendStatus(404);
  res.set('Cache-Control', 'private, no-store');
  next();
});

router.param('id', (req, res, next, id) => {
  if (!/^\d+$/.test(id) || Number(id) > 2147483647) return res.sendStatus(404);
  next();
});

router.get('/:id', optionalAuth, async (req, res, next) => {
  try {
    res.json({ data: await detail(Number(req.params.id), req.user?.id) });
  } catch (err) {
    next(err);
  }
});

router.post('/:id/:action', authenticate, async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    const { action } = req.params;
    if (action === 'bid' || action === 'buy') {
      await bid(id, req.user.id, req.body?.amount, action === 'buy');
    } else {
      const result = await decide(id, req.user.id, action);
      if (result) return res.json({ data: { id: result.id } });
    }
    res.json({ data: await detail(id, req.user.id) });
  } catch (err) {
    next(err);
  }
});

router.use((err, req, res, next) => {
  if (!err.status || err.status >= 500) return next(err);
  res.status(err.status).json({ error: err.message });
});

module.exports = router;
