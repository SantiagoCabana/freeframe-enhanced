'use strict';

const auth = require('../auth');
const db = require('../db');
const { ValidationError, requireString } = require('./shared');

async function handle(req, res, ctx) {
  const user = await auth.authenticate(req, ctx.config);
  const term = requireString(req.query && req.query.q, 'q', 120).trim();
  if (term.length < 2) throw new ValidationError('q must contain at least 2 characters');
  const results = await db.searchAssets(user.id, term, 30);
  res.json(200, { results });
}

module.exports = { handle };
