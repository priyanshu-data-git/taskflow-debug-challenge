const { User } = require('../models');
const { verifyAccessToken } = require('../services/tokenService');
const { unauthorized, asyncHandler } = require('../utils/http');

function extractBearerToken(req) {
  const header = req.headers.authorization || '';
  const [scheme, token] = header.split(' ');
  if (scheme !== 'Bearer' || !token) return null;
  return token.trim();
}

/**
 * Require a valid access token. On success `req.user` is the authenticated
 * user document (without password hash).
 */
const authenticate = asyncHandler(async (req, _res, next) => {
  const token = extractBearerToken(req);
  if (!token) throw unauthorized('Missing bearer token');

  let payload;
  try {
    payload = verifyAccessToken(token);
  } catch (err) {
    throw unauthorized(err.name === 'TokenExpiredError' ? 'Session expired' : 'Invalid token');
  }

  if (!payload || typeof payload.sub !== 'string') throw unauthorized('Invalid token');

  const user = await User.findById(payload.sub);
  if (!user) throw unauthorized('Account no longer exists');

  // Tokens issued before a logout / password change are revoked
if (payload.tv !== undefined && payload.tv !== user.tokenVersion) {
    throw unauthorized('Session has been revoked');
  }

  req.user = user;
  req.auth = payload;
  next();
});

module.exports = { authenticate, extractBearerToken };
