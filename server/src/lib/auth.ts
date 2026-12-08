/** Shared account authentication using signed bearer tokens, never cookies. */
import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { RESTAURANT_TIMEZONE } from '../config/booking.js';
import { ApiError } from './http.js';
import { StaffUser, type StaffUserDocument } from '../models/StaffUser.js';
import { todayInRestaurantTimezone } from './time.js';
import { parseCustomerName, parseCustomerPhone, parseOptionalEmail } from './validation.js';

export const STAFF_TOKEN_TTL_SECONDS = 8 * 60 * 60;
const SCRYPT_PREFIX = 'scrypt';
const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_SALT_BYTES = 16;
const SCRYPT_KEY_BYTES = 64;
const SCRYPT_MAXMEM = 32 * 1024 * 1024;
const DUMMY_PASSWORD_HASH =
  'scrypt$16384$8$1$5bEI1R6Lm/UR3m013JMXzw==$p+HQDVeQ7yOCLRJR+7/aSwLgvJGQoBTAIZosDmCIaNuPUvlOW/cy8l1fc50gDm2faOUZJeiCyk4QEs28xYXeBQ==';
const INVALID_LOGIN_MESSAGE = 'The username or password is incorrect.';

export type AccountRole = 'customer' | 'staff' | 'admin';
export interface AuthenticatedStaff {
  username: string;
  role: 'staff' | 'admin';
}
export interface AuthenticatedAccount {
  id: string;
  username: string;
  role: AccountRole;
}
export interface AccountProfile extends AuthenticatedAccount {
  name: string;
  phone: string;
  email: string | null;
}
export interface AccountSession {
  token: string;
  tokenType: 'Bearer';
  expiresInSeconds: number;
  today: string;
  timezone: string;
  user: AccountProfile;
  staff?: AuthenticatedStaff;
}

function deriveScryptKey(
  password: string,
  salt: Buffer,
  keyLength: number,
  cost: { N: number; r: number; p: number },
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCallback(password, salt, keyLength, { ...cost, maxmem: SCRYPT_MAXMEM }, (error, derivedKey) => {
      if (error !== null) {
        reject(error);
        return;
      }
      resolve(derivedKey);
    });
  });
}

/** Hashes a password with Node's native OpenSSL scrypt implementation. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SCRYPT_SALT_BYTES);
  const derived = await deriveScryptKey(password, salt, SCRYPT_KEY_BYTES, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
  });
  return [
    SCRYPT_PREFIX,
    String(SCRYPT_N),
    String(SCRYPT_R),
    String(SCRYPT_P),
    salt.toString('base64'),
    derived.toString('base64'),
  ].join('$');
}

function isScryptHash(storedHash: string): boolean {
  return storedHash.startsWith(`${SCRYPT_PREFIX}$`);
}

function isPowerOfTwo(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 2 && (value & (value - 1)) === 0;
}

/** Verifies a password against either native scrypt or legacy bcrypt hashes. */
export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  if (isScryptHash(storedHash)) {
    const parts = storedHash.split('$');
    if (parts.length !== 6) return false;
    const N = Number(parts[1]);
    const r = Number(parts[2]);
    const p = Number(parts[3]);
    if (!isPowerOfTwo(N) || N > 65536 || !Number.isSafeInteger(r) || r < 1 || r > 16 || !Number.isSafeInteger(p) || p < 1 || p > 4) {
      return false;
    }
    const salt = Buffer.from(parts[4] ?? '', 'base64');
    const expected = Buffer.from(parts[5] ?? '', 'base64');
    if (salt.length === 0 || expected.length === 0 || expected.length > 128) return false;
    const derived = await deriveScryptKey(password, salt, expected.length, { N, r, p });
    return derived.length === expected.length && timingSafeEqual(derived, expected);
  }
  if (storedHash.startsWith('$2')) {
    return bcrypt.compare(password, storedHash);
  }
  return false;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function jwtSecret(): string {
  const secret = process.env.JWT_SECRET?.trim();
  if (secret === undefined || secret.length < 32) {
    throw new ApiError(500, 'AUTH_NOT_CONFIGURED', 'Sign-in is not configured.');
  }
  return secret;
}
function isAccountRole(value: unknown): value is AccountRole {
  return value === 'customer' || value === 'staff' || value === 'admin';
}
function parseLoginBody(body: unknown): { username: string; password: string } {
  if (!isRecord(body) || typeof body.username !== 'string' || typeof body.password !== 'string' ||
    body.username.trim().length === 0 || body.username.length > 256 ||
    body.password.length === 0) {
    throw ApiError.badRequest('INVALID_CREDENTIALS', INVALID_LOGIN_MESSAGE);
  }
  return { username: body.username.trim().toLowerCase(), password: body.password };
}
function sessionFor(user: StaffUserDocument): AccountSession {
  const profile: AccountProfile = {
    id: String(user._id), username: user.username, role: user.role,
    name: user.name ?? '', phone: user.phone ?? '', email: user.email ?? null,
  };
  // Keep username as subject for compatibility with existing staff tokens.
  const token = jwt.sign({ role: user.role, accountId: profile.id }, jwtSecret(), {
    algorithm: 'HS256', subject: user.username, expiresIn: STAFF_TOKEN_TTL_SECONDS,
  });
  return {
    token, tokenType: 'Bearer', expiresInSeconds: STAFF_TOKEN_TTL_SECONDS,
    today: todayInRestaurantTimezone(), timezone: RESTAURANT_TIMEZONE, user: profile,
    ...(user.role === 'customer' ? {} : { staff: { username: user.username, role: user.role } }),
  };
}

/** Existing exported entry point also accepts customer credentials. */
export async function loginStaff(body: unknown): Promise<AccountSession> {
  const credentials = parseLoginBody(body);
  const user = await StaffUser.findOne({ username: credentials.username }).select('+passwordHash');
  const storedHash = user?.passwordHash ?? DUMMY_PASSWORD_HASH;
  const matches = await verifyPassword(credentials.password, storedHash);
  if (user === null || !matches || !isAccountRole(user.role)) {
    throw new ApiError(401, 'INVALID_CREDENTIALS', INVALID_LOGIN_MESSAGE);
  }
  if (!isScryptHash(storedHash)) {
    const upgradedHash = await hashPassword(credentials.password);
    await StaffUser.updateOne({ _id: user._id }, { $set: { passwordHash: upgradedHash } }).catch(() => undefined);
  }
  return sessionFor(user);
}

export async function registerCustomer(body: unknown): Promise<AccountSession> {
  if (!isRecord(body)) throw ApiError.badRequest('INVALID_BODY', 'Request body must be a JSON object.');
  const username = typeof body.username === 'string' ? body.username.trim().toLowerCase() : '';
  if (!/^[a-z0-9][a-z0-9_.-]{2,63}$/.test(username)) {
    throw ApiError.badRequest('INVALID_USERNAME', 'username must be 3 to 64 letters, digits, dots, underscores or hyphens, starting with a letter or digit.');
  }
  if (typeof body.password !== 'string' || body.password.length < 8 || Buffer.byteLength(body.password, 'utf8') > 72) {
    throw ApiError.badRequest('INVALID_PASSWORD', 'password must be at least 8 characters and at most 72 UTF-8 bytes.');
  }
  if (body.role !== undefined && body.role !== 'customer') {
    throw ApiError.badRequest('INVALID_ROLE', 'Registration creates customer accounts only.');
  }
  const name = parseCustomerName({ customerName: body.name });
  const phone = parseCustomerPhone({ customerPhone: body.phone });
  const email = parseOptionalEmail(body.email) ?? null;
  jwtSecret(); // Fail before writing an account if sessions cannot be issued.
  const passwordHash = await hashPassword(body.password);
  let user: StaffUserDocument;
  try {
    user = await StaffUser.create({ username, passwordHash, role: 'customer', name, phone, email });
  } catch (error) {
    if (isRecord(error) && error.code === 11000) {
      throw ApiError.conflict('USERNAME_TAKEN', 'That username is unavailable.');
    }
    throw error;
  }
  return sessionFor(user);
}

/** Signature and algorithm validation happens before any role gate. */
export function authenticateAccountToken(header: unknown): AuthenticatedAccount {
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) {
    throw new ApiError(401, 'UNAUTHENTICATED', 'Sign-in is required.');
  }
  try {
    const decoded = jwt.verify(header.slice(7).trim(), jwtSecret(), { algorithms: ['HS256'] });
    if (typeof decoded === 'string' || !isAccountRole(decoded.role) ||
      typeof decoded.sub !== 'string' || decoded.sub.length === 0) throw new Error('Invalid session.');
    const id = typeof decoded.accountId === 'string' ? decoded.accountId : '';
    if ((id !== '' || decoded.role === 'customer') && !/^[a-f0-9]{24}$/.test(id)) {
      throw new Error('Invalid account id.');
    }
    return { id, username: decoded.sub, role: decoded.role };
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(401, 'UNAUTHENTICATED', 'Sign-in is required.');
  }
}
export function authenticateStaffToken(header: unknown): AuthenticatedStaff {
  const account = authenticateAccountToken(header);
  if (account.role === 'customer') throw new ApiError(403, 'FORBIDDEN', 'Staff access is required.');
  return { username: account.username, role: account.role };
}
