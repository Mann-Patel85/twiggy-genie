import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import type { Request, Response, NextFunction } from 'express';
import { getDb, getCityCoord, type DietType } from './db.js';
import { normalizeAllergens } from './guardrails.js';

export interface UserProfile {
  id: string;
  email: string;
  name: string;
  city: string;
  address: string;
  lat: number;
  lng: number;
  diet: DietType;
  allergens: string[];
  budget: number;
  created_at: string;
}

interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  name: string;
  city: string;
  address: string;
  lat: number;
  lng: number;
  diet: string;
  allergens: string;
  budget: number;
  created_at: string;
}

function rowToUser(row: UserRow): UserProfile {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    city: row.city,
    address: row.address,
    lat: row.lat,
    lng: row.lng,
    diet: row.diet as DietType,
    allergens: JSON.parse(row.allergens || '[]'),
    budget: row.budget,
    created_at: row.created_at,
  };
}

export function issueToken(userId: string): string {
  const db = getDb();
  const token = `twg_${crypto.randomBytes(24).toString('hex')}`;
  db.prepare('INSERT INTO tokens (token, user_id, created_at) VALUES (?, ?, ?)').run(
    token,
    userId,
    new Date().toISOString()
  );
  return token;
}

export function getUserByToken(token: string): UserProfile | null {
  const db = getDb();
  const row = db
    .prepare(
      `SELECT u.* FROM tokens t JOIN users u ON t.user_id = u.id WHERE t.token = ?`
    )
    .get(token) as UserRow | undefined;
  return row ? rowToUser(row) : null;
}

export function createUser(params: {
  email: string;
  password: string;
  name: string;
  city?: string;
  address?: string;
  diet?: DietType;
  allergens?: string[];
  budget?: number;
}): { user: UserProfile; token: string } {
  const db = getDb();
  const city = params.city?.trim() || 'Bengaluru';
  const coord = getCityCoord(city);
  const id = `usr_${crypto.randomUUID().slice(0, 12)}`;
  const passwordHash = bcrypt.hashSync(params.password, 8);
  const diet: DietType = params.diet ?? 'veg';
  const allergens = normalizeAllergens(params.allergens ?? []);
  const budget = typeof params.budget === 'number' && params.budget > 0 ? params.budget : 500;
  const address = params.address?.trim() || coord.defaultAddress;
  const createdAt = new Date().toISOString();

  db.prepare(
    `INSERT INTO users (id, email, password_hash, name, city, address, lat, lng, diet, allergens, budget, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    params.email.trim().toLowerCase(),
    passwordHash,
    params.name.trim(),
    city,
    address,
    coord.lat,
    coord.lng,
    diet,
    JSON.stringify(allergens),
    budget,
    createdAt
  );

  const user = rowToUser(
    db.prepare('SELECT * FROM users WHERE id = ?').get(id) as unknown as UserRow
  );
  const token = issueToken(id);
  return { user, token };
}

export function loginUser(email: string, password: string): { user: UserProfile; token: string } | null {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM users WHERE email = ?')
    .get(email.trim().toLowerCase()) as UserRow | undefined;
  if (!row) return null;
  if (!bcrypt.compareSync(password, row.password_hash)) return null;
  const token = issueToken(row.id);
  return { user: rowToUser(row), token };
}

export function updateUserProfile(
  userId: string,
  updates: Partial<Pick<UserProfile, 'name' | 'city' | 'address' | 'diet' | 'allergens' | 'budget'>>
): UserProfile {
  const db = getDb();
  const existing = db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as unknown as UserRow;
  const city = updates.city?.trim() || existing.city;
  const coord = getCityCoord(city);
  const lat = updates.city ? coord.lat : existing.lat;
  const lng = updates.city ? coord.lng : existing.lng;
  const address = updates.address?.trim() || (updates.city ? coord.defaultAddress : existing.address);
  const diet = updates.diet ?? existing.diet;
  const allergens =
    updates.allergens !== undefined
      ? JSON.stringify(normalizeAllergens(updates.allergens))
      : existing.allergens;
  const budget = updates.budget ?? existing.budget;
  const name = updates.name?.trim() || existing.name;

  db.prepare(
    `UPDATE users SET name = ?, city = ?, address = ?, lat = ?, lng = ?, diet = ?, allergens = ?, budget = ? WHERE id = ?`
  ).run(name, city, address, lat, lng, diet, allergens, budget, userId);

  return rowToUser(db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as unknown as UserRow);
}

export interface AuthedRequest extends Request {
  user?: UserProfile;
  bearerToken?: string;
}

export function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header) return null;
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}

export function requireAuth(req: AuthedRequest, res: Response, next: NextFunction): void {
  const token = extractBearerToken(req) || (typeof req.query.token === 'string' ? req.query.token : null);
  if (!token) {
    res.status(401).json({ error: 'Missing Authorization Bearer token' });
    return;
  }
  const user = getUserByToken(token);
  if (!user) {
    res.status(401).json({ error: 'Invalid or expired token' });
    return;
  }
  req.user = user;
  req.bearerToken = token;
  next();
}
