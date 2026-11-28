// A page can claim any user id. The app's backend proves it by signing the id with the project
// secret: HMAC-SHA256(secret, userId) as hex. Used for submissions and for reading one's history.
import crypto from 'node:crypto';

export function signUserId(secret, userId) {
  return crypto.createHmac('sha256', secret).update(String(userId)).digest('hex');
}

export function verifyUserSignature(secret, userId, signature) {
  if (!userId || typeof signature !== 'string') return false;
  const want = Buffer.from(signUserId(secret, userId));
  const got = Buffer.from(signature.toLowerCase());
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}
