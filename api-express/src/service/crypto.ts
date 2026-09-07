import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { SECRET } from '~/config.ts';

const algorithm = 'aes-256-ctr';

const ENCRYPTION_KEY = crypto.scryptSync(SECRET, 'salt', 32);

const IV_LENGTH = 16;

export const encrypt = (text: string) => {
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(algorithm, ENCRYPTION_KEY, iv);
  const encrypted = Buffer.concat([cipher.update(text), cipher.final()]);
  return `${iv.toString('hex')}:${encrypted.toString('hex')}`;
};

export const decrypt = (text: string) => {
  const [ivPart, encryptedPart] = text.split(':');
  if (!ivPart || !encryptedPart) {
    throw new Error('Invalid text.');
  }

  const iv = Buffer.from(ivPart, 'hex');
  const encryptedText = Buffer.from(encryptedPart, 'hex');
  const decipher = crypto.createDecipheriv(algorithm, ENCRYPTION_KEY, iv);
  const decrypted = Buffer.concat([decipher.update(encryptedText), decipher.final()]);
  return decrypted.toString();
};

export async function comparePassword(password: string, expected: string) {
  return bcrypt.compare(password, expected);
}

export function hashPassword(password: string) {
  return bcrypt.hash(password, 10);
}

/**
 * A plain hex digest. OAuth codes and tokens are stored through this, never in clear: a
 * database read must not be a token leak.
 */
export function sha256(text: string) {
  return crypto.createHash('sha256').update(text).digest('hex');
}
