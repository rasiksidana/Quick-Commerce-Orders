import { createHmac, timingSafeEqual } from 'node:crypto';

export function sign(text, secret) {
  return createHmac('sha256', secret).update(text).digest('hex');
}

export function isValidSignature(text, signature, secret) {
  const expected = Buffer.from(sign(text, secret));
  const received = Buffer.from(String(signature ?? ''));
  // timingSafeEqual takes the same time however many characters match, so an
  // attacker can't guess the signature one character at a time.
  return expected.length === received.length && timingSafeEqual(expected, received);
}
