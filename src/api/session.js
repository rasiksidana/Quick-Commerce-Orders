// Guests get a signed cookie holding a random user id. There are no passwords
// because this project is about orders. A real shop would put its login here.
import { randomUUID } from 'node:crypto';
import { config } from '../lib/config.js';
import { isValidSignature, sign } from '../lib/signing.js';

const COOKIE = 'session';

export function createSessionCookie(userId = randomUUID()) {
  return `${COOKIE}=${userId}.${sign(userId, config.sessionSecret)}`;
}

export function session(req, res, next) {
  const cookie = (req.headers.cookie ?? '').split('; ').find((c) => c.startsWith(`${COOKIE}=`));
  const [userId, signature] = (cookie?.slice(COOKIE.length + 1) ?? '').split('.');
  if (userId && isValidSignature(userId, signature, config.sessionSecret)) {
    req.userId = userId;
  } else {
    req.userId = randomUUID();
    // HttpOnly hides the cookie from page scripts. SameSite stops other
    // websites from sending requests as this customer.
    res.append('Set-Cookie',
      `${createSessionCookie(req.userId)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000`);
  }
  next();
}
