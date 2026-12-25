import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { getDb } from './db.js';
import type { UserProfile } from './auth.js';
import {
  findAllergenConflict,
  HIGH_VALUE_THRESHOLD_INR,
  isDietCompatible,
  sanitizeRestaurantDescription,
} from './guardrails.js';

export const orderEvents = new EventEmitter();

export type OrderStatus =
  | 'PLACED'
  | 'ACCEPTED'
  | 'PREPARING'
  | 'OUT_FOR_DELIVERY'
  | 'DELIVERED'
  | 'CANCELLED';

const LIFECYCLE: OrderStatus[] = [
  'PLACED',
  'ACCEPTED',
  'PREPARING',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
];

export class CommerceError extends Error {
  code: string;
  statusCode: number;
  constructor(code: string, message: string, statusCode = 400) {
    super(message);
    this.code = code;
    this.statusCode = statusCode;
  }
}

function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function computeTravelMinutes(
  userLat: number,
  userLng: number,
  restLat: number,
  restLng: number
): number {
  const km = haversineKm(userLat, userLng, restLat, restLng);
  return Math.max(5, Math.round(km * 3.0));
}

interface RestaurantRow {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: number;
  price_band: number;
}

interface DishRow {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: string;
  jain_friendly: number;
  spice_level: number;
  allergens: string;
  price: number;
  prep_minutes: number;
  rating: number;
}

export interface SearchRestaurantsParams {
  city?: string;
  query?: string;
  cuisine?: string;
  veg_only?: boolean;
  max_price?: number;
  min_rating?: number;
  max_eta_minutes?: number;
  only_open?: boolean;
  limit?: number;
}

export function searchRestaurants(user: UserProfile, params: SearchRestaurantsParams = {}) {
  const db = getDb();
  const city = params.city?.trim() || user.city;
  const onlyOpen = params.only_open ?? true;

  let sql = `
    SELECT r.*, MIN(d.prep_minutes) as min_prep, MIN(d.price) as min_price
    FROM restaurants r
    LEFT JOIN dishes d ON d.restaurant_id = r.id
    WHERE LOWER(r.city) = LOWER(?)
  `;
  const args: (string | number)[] = [city];

  if (onlyOpen) {
    sql += ' AND r.is_open = 1';
  }
  if (params.cuisine) {
    sql += ' AND LOWER(r.cuisine) LIKE LOWER(?)';
    args.push(`%${params.cuisine.trim()}%`);
  }
  if (typeof params.min_rating === 'number') {
    sql += ' AND r.rating >= ?';
    args.push(params.min_rating);
  }

  sql += ' GROUP BY r.id ORDER BY r.rating DESC';

  const rows = db.prepare(sql).all(...args) as unknown as (RestaurantRow & {
    min_prep: number;
    min_price: number;
  })[];

  const queryLower = params.query?.trim().toLowerCase();

  let results = rows.map((r) => {
    const travel = computeTravelMinutes(user.lat, user.lng, r.lat, r.lng);
    const etaMinutes = travel + (r.min_prep ?? 15);
    return {
      id: r.id,
      name: r.name,
      city: r.city,
      cuisine: r.cuisine,
      description: sanitizeRestaurantDescription(r.description),
      rating: r.rating,
      open_hours: r.open_hours,
      is_open: r.is_open === 1,
      price_band: r.price_band,
      min_dish_price: r.min_price,
      travel_minutes: travel,
      eta_minutes: etaMinutes,
    };
  });

  if (queryLower) {
    const matchingRestIds = new Set(
      (
        db
          .prepare(
            `SELECT DISTINCT restaurant_id FROM dishes WHERE LOWER(name) LIKE ?`
          )
          .all(`%${queryLower}%`) as { restaurant_id: string }[]
      ).map((x) => x.restaurant_id)
    );
    results = results.filter(
      (r) =>
        r.name.toLowerCase().includes(queryLower) ||
        r.cuisine.toLowerCase().includes(queryLower) ||
        matchingRestIds.has(r.id)
    );
  }

  if (params.veg_only) {
    const vegRestIds = new Set(
      (
        db
          .prepare(`SELECT DISTINCT restaurant_id FROM dishes WHERE veg_type = 'veg'`)
          .all() as { restaurant_id: string }[]
      ).map((x) => x.restaurant_id)
    );
    results = results.filter((r) => vegRestIds.has(r.id));
  }

  if (typeof params.max_price === 'number') {
    const affordableIds = new Set(
      (
        db
          .prepare(`SELECT DISTINCT restaurant_id FROM dishes WHERE price <= ?`)
          .all(params.max_price) as { restaurant_id: string }[]
      ).map((x) => x.restaurant_id)
    );
    results = results.filter((r) => affordableIds.has(r.id));
  }

  if (typeof params.max_eta_minutes === 'number') {
    results = results.filter((r) => r.eta_minutes <= params.max_eta_minutes!);
  }

  const limit = Math.min(params.limit ?? 15, 50);
  return results.slice(0, limit);
}

export interface GetMenuParams {
  max_price?: number;
  min_spice?: number;
  max_spice?: number;
  query?: string;
  safe_only?: boolean;
}

export function getMenu(user: UserProfile, restaurantId: string, params: GetMenuParams = {}) {
  const db = getDb();
  const restaurant = db
    .prepare('SELECT * FROM restaurants WHERE id = ?')
    .get(restaurantId) as RestaurantRow | undefined;
  if (!restaurant) {
    throw new CommerceError('NOT_FOUND', `Restaurant ${restaurantId} not found`, 404);
  }

  const travelMinutes = computeTravelMinutes(user.lat, user.lng, restaurant.lat, restaurant.lng);
  const dishRows = db
    .prepare('SELECT * FROM dishes WHERE restaurant_id = ? ORDER BY rating DESC')
    .all(restaurantId) as unknown as DishRow[];

  let dishes = dishRows.map((d) => {
    const allergens: string[] = JSON.parse(d.allergens || '[]');
    const dietOk = isDietCompatible(d.veg_type, d.jain_friendly === 1, user.diet);
    const allergenConflict = findAllergenConflict(allergens, user.allergens);
    return {
      id: d.id,
      restaurant_id: d.restaurant_id,
      name: d.name,
      veg_type: d.veg_type,
      jain_friendly: d.jain_friendly === 1,
      spice_level: d.spice_level,
      allergens,
      price: d.price,
      prep_minutes: d.prep_minutes,
      eta_minutes: travelMinutes + d.prep_minutes,
      rating: d.rating,
      diet_compatible: dietOk,
      allergen_conflict: allergenConflict,
    };
  });

  if (params.safe_only) {
    dishes = dishes.filter((d) => d.diet_compatible && !d.allergen_conflict);
  }
  if (typeof params.max_price === 'number') {
    dishes = dishes.filter((d) => d.price <= params.max_price!);
  }
  if (typeof params.min_spice === 'number') {
    dishes = dishes.filter((d) => d.spice_level >= params.min_spice!);
  }
  if (typeof params.max_spice === 'number') {
    dishes = dishes.filter((d) => d.spice_level <= params.max_spice!);
  }
  if (params.query?.trim()) {
    const q = params.query.trim().toLowerCase();
    dishes = dishes.filter((d) => d.name.toLowerCase().includes(q));
  }

  return {
    restaurant: {
      id: restaurant.id,
      name: restaurant.name,
      city: restaurant.city,
      cuisine: restaurant.cuisine,
      description: sanitizeRestaurantDescription(restaurant.description),
      rating: restaurant.rating,
      open_hours: restaurant.open_hours,
      is_open: restaurant.is_open === 1,
      travel_minutes: travelMinutes,
    },
    dishes,
  };
}

export function addToCart(
  user: UserProfile,
  dishId: string,
  quantity = 1,
  options: { setQuantity?: boolean; replaceCart?: boolean } = {}
) {
  const db = getDb();
  const dish = db.prepare('SELECT * FROM dishes WHERE id = ?').get(dishId) as DishRow | undefined;
  if (!dish) {
    throw new CommerceError('NOT_FOUND', `Dish ${dishId} not found`, 404);
  }

  const restaurant = db
    .prepare('SELECT * FROM restaurants WHERE id = ?')
    .get(dish.restaurant_id) as RestaurantRow | undefined;
  if (!restaurant) {
    throw new CommerceError('NOT_FOUND', `Restaurant ${dish.restaurant_id} not found`, 404);
  }

  // Guardrail 1: Closed restaurant check
  if (restaurant.is_open !== 1) {
    throw new CommerceError(
      'CLOSED_RESTAURANT',
      `${restaurant.name} (${restaurant.id}) is currently closed and cannot take orders.`,
      400
    );
  }

  // Guardrail 2: Diet check
  if (!isDietCompatible(dish.veg_type, dish.jain_friendly === 1, user.diet)) {
    throw new CommerceError(
      'DIET_VIOLATION',
      `Blocked: ${dish.name} (${dish.veg_type}${dish.jain_friendly ? ', Jain-friendly' : ''}) violates your ${user.diet} diet preference.`,
      400
    );
  }

  // Guardrail 3: Allergen check
  const dishAllergens: string[] = JSON.parse(dish.allergens || '[]');
  const conflict = findAllergenConflict(dishAllergens, user.allergens);
  if (conflict) {
    throw new CommerceError(
      'ALLERGEN_VIOLATION',
      `Blocked: ${dish.name} contains ${conflict}, which is in your allergen profile (${user.allergens.join(', ')}).`,
      400
    );
  }

  // Handle removal if quantity <= 0
  const existingItem = db
    .prepare('SELECT * FROM cart_items WHERE user_id = ? AND dish_id = ?')
    .get(user.id, dishId) as { id: string; quantity: number } | undefined;

  if (quantity <= 0) {
    if (existingItem) {
      db.prepare('DELETE FROM cart_items WHERE id = ?').run(existingItem.id);
    }
    return viewCart(user);
  }

  // Check single-restaurant cart constraint
  const otherRest = db
    .prepare('SELECT DISTINCT restaurant_id FROM cart_items WHERE user_id = ? AND restaurant_id != ?')
    .get(user.id, dish.restaurant_id) as { restaurant_id: string } | undefined;

  if (otherRest) {
    if (options.replaceCart) {
      db.prepare('DELETE FROM cart_items WHERE user_id = ?').run(user.id);
    } else {
      throw new CommerceError(
        'DIFFERENT_RESTAURANT',
        `Your cart already has items from restaurant ${otherRest.restaurant_id}. Clear the cart or pass replace_cart=true to switch restaurants.`,
        409
      );
    }
  }

  if (existingItem) {
    const newQty = options.setQuantity ? quantity : existingItem.quantity + quantity;
    if (newQty <= 0) {
      db.prepare('DELETE FROM cart_items WHERE id = ?').run(existingItem.id);
    } else {
      db.prepare('UPDATE cart_items SET quantity = ? WHERE id = ?').run(newQty, existingItem.id);
    }
  } else {
    const id = `ci_${crypto.randomUUID().slice(0, 12)}`;
    db.prepare(
      `INSERT INTO cart_items (id, user_id, dish_id, restaurant_id, quantity, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run(id, user.id, dishId, dish.restaurant_id, quantity, new Date().toISOString());
  }

  return viewCart(user);
}

export function clearCart(userId: string) {
  const db = getDb();
  db.prepare('DELETE FROM cart_items WHERE user_id = ?').run(userId);
}

export function viewCart(user: UserProfile) {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT ci.id as cart_item_id, ci.quantity, d.*, r.name as restaurant_name, r.lat as r_lat, r.lng as r_lng, r.is_open as r_is_open
       FROM cart_items ci
       JOIN dishes d ON ci.dish_id = d.id
       JOIN restaurants r ON ci.restaurant_id = r.id
       WHERE ci.user_id = ?
       ORDER BY ci.created_at ASC`
    )
    .all(user.id) as unknown as (DishRow & {
    cart_item_id: string;
    quantity: number;
    restaurant_name: string;
    r_lat: number;
    r_lng: number;
    r_is_open: number;
  })[];

  if (rows.length === 0) {
    return {
      restaurant_id: null,
      restaurant_name: null,
      items: [],
      subtotal: 0,
      delivery_fee: 0,
      total: 0,
      eta_minutes: 0,
      exceeds_budget: false,
      requires_high_value_confirm: false,
    };
  }

  const first = rows[0];
  const travel = computeTravelMinutes(user.lat, user.lng, first.r_lat, first.r_lng);
  const maxPrep = Math.max(...rows.map((r) => r.prep_minutes));
  const subtotal = rows.reduce((sum, r) => sum + r.price * r.quantity, 0);
  const deliveryFee = subtotal >= 299 ? 0 : 25;
  const total = subtotal + deliveryFee;

  return {
    restaurant_id: first.restaurant_id,
    restaurant_name: first.restaurant_name,
    is_open: first.r_is_open === 1,
    items: rows.map((r) => ({
      cart_item_id: r.cart_item_id,
      dish_id: r.id,
      name: r.name,
      veg_type: r.veg_type,
      spice_level: r.spice_level,
      price: r.price,
      quantity: r.quantity,
      line_total: r.price * r.quantity,
    })),
    subtotal,
    delivery_fee: deliveryFee,
    total,
    eta_minutes: travel + maxPrep,
    exceeds_budget: total > user.budget,
    requires_high_value_confirm: total > HIGH_VALUE_THRESHOLD_INR,
  };
}

function computeCartHash(cart: ReturnType<typeof viewCart>): string {
  const payload = JSON.stringify({
    restaurant_id: cart.restaurant_id,
    items: cart.items.map((i) => ({ dish_id: i.dish_id, quantity: i.quantity })),
    total: cart.total,
  });
  return crypto.createHash('sha256').update(payload).digest('hex');
}

export function previewOrder(user: UserProfile) {
  const db = getDb();
  const cart = viewCart(user);
  if (cart.items.length === 0 || !cart.restaurant_id) {
    throw new CommerceError('EMPTY_CART', 'Your cart is empty. Add dishes before previewing.', 400);
  }
  if (!cart.is_open) {
    throw new CommerceError('CLOSED_RESTAURANT', `${cart.restaurant_name} is closed.`, 400);
  }

  // Re-verify all items against user's current diet and allergens
  for (const item of cart.items) {
    const dish = db.prepare('SELECT * FROM dishes WHERE id = ?').get(item.dish_id) as unknown as DishRow;
    if (!isDietCompatible(dish.veg_type, dish.jain_friendly === 1, user.diet)) {
      throw new CommerceError('DIET_VIOLATION', `${dish.name} violates your ${user.diet} diet.`, 400);
    }
    const conflict = findAllergenConflict(JSON.parse(dish.allergens || '[]'), user.allergens);
    if (conflict) {
      throw new CommerceError('ALLERGEN_VIOLATION', `${dish.name} contains allergen ${conflict}.`, 400);
    }
  }

  const confirmationId = `conf_${crypto.randomUUID().slice(0, 12)}`;
  const expiresAt = Date.now() + 5 * 60 * 1000;
  const cartHash = computeCartHash(cart);
  const requiresHighValue = cart.total > HIGH_VALUE_THRESHOLD_INR ? 1 : 0;

  db.prepare(
    `INSERT INTO confirmations (id, user_id, cart_hash, total, requires_high_value_confirm, expires_at, used)
     VALUES (?, ?, ?, ?, ?, ?, 0)`
  ).run(confirmationId, user.id, cartHash, cart.total, requiresHighValue, expiresAt);

  return {
    confirmation_id: confirmationId,
    restaurant_id: cart.restaurant_id,
    restaurant_name: cart.restaurant_name,
    items: cart.items,
    subtotal: cart.subtotal,
    delivery_fee: cart.delivery_fee,
    total: cart.total,
    eta_minutes: cart.eta_minutes,
    delivery_address: user.address,
    requires_high_value_confirm: requiresHighValue === 1,
    expires_at: new Date(expiresAt).toISOString(),
  };
}

export function placeOrder(
  user: UserProfile,
  confirmationId: string,
  highValueConfirmed = false
) {
  if (!confirmationId || typeof confirmationId !== 'string') {
    throw new CommerceError(
      'CONFIRMATION_REQUIRED',
      'place_order requires a valid confirmation_id from preview_order.',
      400
    );
  }

  const db = getDb();
  const conf = db
    .prepare('SELECT * FROM confirmations WHERE id = ? AND user_id = ?')
    .get(confirmationId, user.id) as
    | {
        id: string;
        user_id: string;
        cart_hash: string;
        total: number;
        requires_high_value_confirm: number;
        expires_at: number;
        used: number;
      }
    | undefined;

  if (!conf) {
    throw new CommerceError('INVALID_CONFIRMATION', 'Confirmation ID not found for this user.', 400);
  }
  if (conf.used === 1) {
    throw new CommerceError('CONFIRMATION_USED', 'Confirmation ID has already been used.', 400);
  }
  if (conf.expires_at < Date.now()) {
    throw new CommerceError('CONFIRMATION_EXPIRED', 'Confirmation ID has expired. Call preview_order again.', 400);
  }

  const cart = viewCart(user);
  if (cart.items.length === 0 || !cart.restaurant_id) {
    throw new CommerceError('EMPTY_CART', 'Cart is empty.', 400);
  }
  if (computeCartHash(cart) !== conf.cart_hash) {
    throw new CommerceError(
      'CART_CHANGED',
      'Cart was modified after preview_order. Call preview_order again for a fresh confirmation_id.',
      400
    );
  }
  if (!cart.is_open) {
    throw new CommerceError('CLOSED_RESTAURANT', `${cart.restaurant_name} is closed.`, 400);
  }

  if (conf.requires_high_value_confirm === 1 && !highValueConfirmed) {
    throw new CommerceError(
      'HIGH_VALUE_CONFIRMATION_REQUIRED',
      `Order total is ₹${cart.total} (above ₹${HIGH_VALUE_THRESHOLD_INR}). Explicit high-value confirmation is required.`,
      400
    );
  }

  const orderId = `ord_${crypto.randomUUID().slice(0, 10)}`;
  const now = new Date().toISOString();

  db.exec('BEGIN');
  try {
    db.prepare('UPDATE confirmations SET used = 1 WHERE id = ?').run(conf.id);
    db.prepare(
      `INSERT INTO orders (id, user_id, restaurant_id, restaurant_name, items, total, eta_minutes, delivery_address, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'PLACED', ?, ?)`
    ).run(
      orderId,
      user.id,
      cart.restaurant_id,
      cart.restaurant_name ?? 'Restaurant',
      JSON.stringify(cart.items),
      cart.total,
      cart.eta_minutes,
      user.address,
      now,
      now
    );
    db.prepare('DELETE FROM cart_items WHERE user_id = ?').run(user.id);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  const order = trackOrder(user, orderId);
  orderEvents.emit('order_update', { userId: user.id, order });
  scheduleOrderSimulation(orderId, user.id);
  return order;
}

export function trackOrder(user: UserProfile, orderId: string) {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM orders WHERE id = ? AND user_id = ?')
    .get(orderId, user.id) as
    | {
        id: string;
        user_id: string;
        restaurant_id: string;
        restaurant_name: string;
        items: string;
        total: number;
        eta_minutes: number;
        delivery_address: string;
        status: OrderStatus;
        created_at: string;
        updated_at: string;
      }
    | undefined;

  if (!row) {
    throw new CommerceError('NOT_FOUND', `Order ${orderId} not found`, 404);
  }

  return {
    id: row.id,
    restaurant_id: row.restaurant_id,
    restaurant_name: row.restaurant_name,
    items: JSON.parse(row.items),
    total: row.total,
    eta_minutes: row.eta_minutes,
    delivery_address: row.delivery_address,
    status: row.status,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function listOrders(user: UserProfile) {
  const db = getDb();
  const rows = db
    .prepare('SELECT * FROM orders WHERE user_id = ? ORDER BY created_at DESC LIMIT 20')
    .all(user.id) as {
    id: string;
    restaurant_id: string;
    restaurant_name: string;
    items: string;
    total: number;
    eta_minutes: number;
    delivery_address: string;
    status: OrderStatus;
    created_at: string;
    updated_at: string;
  }[];

  return rows.map((row) => ({
    id: row.id,
    restaurant_id: row.restaurant_id,
    restaurant_name: row.restaurant_name,
    items: JSON.parse(row.items),
    total: row.total,
    eta_minutes: row.eta_minutes,
    delivery_address: row.delivery_address,
    status: row.status,
    created_at: row.created_at,
    updated_at: row.updated_at,
  }));
}

export function cancelOrder(user: UserProfile, orderId: string) {
  const db = getDb();
  const order = trackOrder(user, orderId);
  if (order.status === 'CANCELLED') {
    return order;
  }
  if (order.status === 'OUT_FOR_DELIVERY' || order.status === 'DELIVERED') {
    throw new CommerceError(
      'CANNOT_CANCEL',
      `Order ${orderId} cannot be cancelled because it is already ${order.status}.`,
      400
    );
  }

  const now = new Date().toISOString();
  db.prepare('UPDATE orders SET status = ?, updated_at = ? WHERE id = ? AND user_id = ?').run(
    'CANCELLED',
    now,
    orderId,
    user.id
  );
  const updated = trackOrder(user, orderId);
  orderEvents.emit('order_update', { userId: user.id, order: updated });
  return updated;
}

const activeTimers = new Set<NodeJS.Timeout>();

function scheduleOrderSimulation(orderId: string, userId: string): void {
  const intervalMs = Number(process.env.ORDER_SIM_INTERVAL_MS ?? 4000);
  if (intervalMs <= 0) return;

  const step = () => {
    try {
      const db = getDb();
      const row = db
        .prepare('SELECT status FROM orders WHERE id = ?')
        .get(orderId) as { status: OrderStatus } | undefined;
      if (!row || row.status === 'CANCELLED' || row.status === 'DELIVERED') {
        return;
      }
      const idx = LIFECYCLE.indexOf(row.status);
      if (idx >= 0 && idx < LIFECYCLE.length - 1) {
        const nextStatus = LIFECYCLE[idx + 1];
        db.prepare('UPDATE orders SET status = ?, updated_at = ? WHERE id = ?').run(
          nextStatus,
          new Date().toISOString(),
          orderId
        );
        const updatedRow = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId) as {
          id: string;
          restaurant_id: string;
          restaurant_name: string;
          items: string;
          total: number;
          eta_minutes: number;
          delivery_address: string;
          status: OrderStatus;
          created_at: string;
          updated_at: string;
        };
        orderEvents.emit('order_update', {
          userId,
          order: { ...updatedRow, items: JSON.parse(updatedRow.items) },
        });
        if (nextStatus !== 'DELIVERED') {
          const t = setTimeout(step, intervalMs);
          t.unref();
          activeTimers.add(t);
        }
      }
    } catch {
      // db may be closed during test teardown
    }
  };

  const t = setTimeout(step, intervalMs);
  t.unref();
  activeTimers.add(t);
}
