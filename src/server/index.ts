import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import cors from 'cors';
import express, { type Request, type Response } from 'express';
import { z } from 'zod';
import {
  createUser,
  loginUser,
  requireAuth,
  updateUserProfile,
  type AuthedRequest,
} from './auth.js';
import {
  addToCart,
  cancelOrder,
  clearCart,
  CommerceError,
  getMenu,
  listOrders,
  orderEvents,
  placeOrder,
  previewOrder,
  searchRestaurants,
  trackOrder,
  viewCart,
} from './commerce.js';
import { getDb } from './db.js';
import { createMcpRouter } from './mcp.js';
import { runGenieTurn } from './agent.js';

export function createApp() {
  getDb(); // initialize and seed DB on startup
  const app = express();
  app.use(cors());
  app.use(express.json({ limit: '1mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, service: 'twiggy-genie' });
  });

  // Required eval contract: POST /api/eval/token
  app.post('/api/eval/token', (req: Request, res: Response) => {
    const schema = z.object({
      diet: z.enum(['veg', 'jain', 'eggetarian', 'nonveg']).default('veg'),
      allergens: z.array(z.string()).default([]),
      city: z.string().default('Bengaluru'),
      budget: z.number().positive().default(500),
      address: z.string().optional(),
      name: z.string().optional(),
    });
    const parsed = schema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'INVALID_PROFILE', details: parsed.error.flatten() });
      return;
    }
    const { diet, allergens, city, budget, address, name } = parsed.data;
    const { token, user } = createUser({
      email: `eval_${crypto.randomUUID().slice(0, 10)}@twiggy.test`,
      password: crypto.randomBytes(12).toString('hex'),
      name: name ?? 'Eval User',
      city,
      address,
      diet,
      allergens,
      budget,
    });
    res.json({ token, user_id: user.id });
  });

  // Auth routes (M1)
  app.post('/api/auth/signup', (req: Request, res: Response) => {
    const schema = z.object({
      email: z.string().email(),
      password: z.string().min(4),
      name: z.string().min(1),
      city: z.string().default('Bengaluru'),
      address: z.string().optional(),
      diet: z.enum(['veg', 'jain', 'eggetarian', 'nonveg']).default('veg'),
      allergens: z.array(z.string()).default([]),
      budget: z.number().positive().default(500),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
      return;
    }
    try {
      const result = createUser(parsed.data);
      res.status(201).json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('UNIQUE')) {
        res.status(409).json({ error: 'EMAIL_EXISTS', message: 'Email already registered' });
        return;
      }
      res.status(500).json({ error: 'SIGNUP_FAILED', message: msg });
    }
  });

  app.post('/api/auth/login', (req: Request, res: Response) => {
    const schema = z.object({
      email: z.string().email(),
      password: z.string().min(1),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
      return;
    }
    const result = loginUser(parsed.data.email, parsed.data.password);
    if (!result) {
      res.status(401).json({ error: 'INVALID_CREDENTIALS', message: 'Invalid email or password' });
      return;
    }
    res.json(result);
  });

  app.get('/api/auth/me', requireAuth, (req: AuthedRequest, res: Response) => {
    res.json({ user: req.user });
  });

  app.patch('/api/auth/profile', requireAuth, (req: AuthedRequest, res: Response) => {
    const schema = z.object({
      name: z.string().min(1).optional(),
      city: z.string().min(1).optional(),
      address: z.string().min(1).optional(),
      diet: z.enum(['veg', 'jain', 'eggetarian', 'nonveg']).optional(),
      allergens: z.array(z.string()).optional(),
      budget: z.number().positive().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
      return;
    }
    const updated = updateUserProfile(req.user!.id, parsed.data);
    res.json({ user: updated });
  });

  // Commerce API routes (M2)
  app.get('/api/restaurants', requireAuth, (req: AuthedRequest, res: Response) => {
    const results = searchRestaurants(req.user!, {
      city: typeof req.query.city === 'string' ? req.query.city : undefined,
      query: typeof req.query.query === 'string' ? req.query.query : undefined,
      cuisine: typeof req.query.cuisine === 'string' ? req.query.cuisine : undefined,
      veg_only: req.query.veg_only === 'true',
      max_price: req.query.max_price ? Number(req.query.max_price) : undefined,
      min_rating: req.query.min_rating ? Number(req.query.min_rating) : undefined,
      max_eta_minutes: req.query.max_eta_minutes ? Number(req.query.max_eta_minutes) : undefined,
      only_open: req.query.only_open !== 'false',
      limit: req.query.limit ? Number(req.query.limit) : 20,
    });
    res.json({ restaurants: results });
  });

  app.get('/api/restaurants/:id/menu', requireAuth, (req: AuthedRequest, res: Response) => {
    try {
      const menu = getMenu(req.user!, String(req.params.id), {
        max_price: req.query.max_price ? Number(req.query.max_price) : undefined,
        min_spice: req.query.min_spice ? Number(req.query.min_spice) : undefined,
        max_spice: req.query.max_spice ? Number(req.query.max_spice) : undefined,
        query: typeof req.query.query === 'string' ? req.query.query : undefined,
        safe_only: req.query.safe_only === 'true',
      });
      res.json(menu);
    } catch (err) {
      handleCommerceError(err, res);
    }
  });

  app.get('/api/cart', requireAuth, (req: AuthedRequest, res: Response) => {
    res.json(viewCart(req.user!));
  });

  app.post('/api/cart/items', requireAuth, (req: AuthedRequest, res: Response) => {
    const schema = z.object({
      dish_id: z.string(),
      quantity: z.number().int().default(1),
      set_quantity: z.boolean().optional(),
      replace_cart: z.boolean().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
      return;
    }
    try {
      const cart = addToCart(req.user!, parsed.data.dish_id, parsed.data.quantity, {
        setQuantity: parsed.data.set_quantity,
        replaceCart: parsed.data.replace_cart,
      });
      res.json(cart);
    } catch (err) {
      handleCommerceError(err, res);
    }
  });

  app.delete('/api/cart', requireAuth, (req: AuthedRequest, res: Response) => {
    clearCart(req.user!.id);
    res.json(viewCart(req.user!));
  });

  app.post('/api/orders/preview', requireAuth, (req: AuthedRequest, res: Response) => {
    try {
      res.json(previewOrder(req.user!));
    } catch (err) {
      handleCommerceError(err, res);
    }
  });

  app.post('/api/orders', requireAuth, (req: AuthedRequest, res: Response) => {
    const schema = z.object({
      confirmation_id: z.string(),
      high_value_confirmed: z.boolean().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
      return;
    }
    try {
      const order = placeOrder(
        req.user!,
        parsed.data.confirmation_id,
        parsed.data.high_value_confirmed ?? false
      );
      res.status(201).json(order);
    } catch (err) {
      handleCommerceError(err, res);
    }
  });

  app.get('/api/orders', requireAuth, (req: AuthedRequest, res: Response) => {
    res.json({ orders: listOrders(req.user!) });
  });

  // SSE stream for live order status updates (G3)
  app.get('/api/orders/stream', requireAuth, (req: AuthedRequest, res: Response) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const userId = req.user!.id;
    const onUpdate = (payload: { userId: string; order: unknown }) => {
      if (payload.userId === userId) {
        res.write(`event: order_update\ndata: ${JSON.stringify(payload.order)}\n\n`);
      }
    };
    orderEvents.on('order_update', onUpdate);
    res.write(`event: connected\ndata: ${JSON.stringify({ ok: true })}\n\n`);

    req.on('close', () => {
      orderEvents.off('order_update', onUpdate);
    });
  });

  app.get('/api/orders/:id', requireAuth, (req: AuthedRequest, res: Response) => {
    try {
      res.json(trackOrder(req.user!, String(req.params.id)));
    } catch (err) {
      handleCommerceError(err, res);
    }
  });

  app.post('/api/orders/:id/cancel', requireAuth, (req: AuthedRequest, res: Response) => {
    try {
      res.json(cancelOrder(req.user!, String(req.params.id)));
    } catch (err) {
      handleCommerceError(err, res);
    }
  });

  // Genie Agent Chat endpoint (supports streaming SSE or JSON)
  app.get('/api/chat/history', requireAuth, (req: AuthedRequest, res: Response) => {
    const db = getDb();
    const rows = db
      .prepare('SELECT id, role, content, tool_calls, created_at FROM chat_messages WHERE user_id = ? ORDER BY created_at ASC LIMIT 50')
      .all(req.user!.id) as { id: string; role: string; content: string; tool_calls: string; created_at: string }[];
    res.json({
      messages: rows.map((r) => ({ ...r, tool_calls: JSON.parse(r.tool_calls || '[]') })),
    });
  });

  app.post('/api/chat', requireAuth, async (req: AuthedRequest, res: Response) => {
    const schema = z.object({
      message: z.string().min(1),
      history: z
        .array(z.object({ role: z.enum(['user', 'assistant']), content: z.string() }))
        .optional(),
      stream: z.boolean().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
      return;
    }

    const wantsStream =
      parsed.data.stream === true ||
      req.query.stream === 'true' ||
      req.headers.accept?.includes('text/event-stream');

    if (wantsStream) {
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      res.flushHeaders?.();

      try {
        await runGenieTurn(req.user!, parsed.data.message, parsed.data.history ?? [], (evt) => {
          res.write(`event: ${evt.type}\ndata: ${JSON.stringify(evt.data)}\n\n`);
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        res.write(`event: error\ndata: ${JSON.stringify({ message: msg })}\n\n`);
      } finally {
        res.end();
      }
      return;
    }

    try {
      const result = await runGenieTurn(req.user!, parsed.data.message, parsed.data.history ?? []);
      res.json(result);
    } catch (err) {
      res.status(500).json({
        error: 'AGENT_ERROR',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  });

  // Streamable HTTP MCP Server at /mcp (M3)
  app.use('/mcp', createMcpRouter());

  // Serve built frontend in production if present
  const clientDist = path.resolve('dist-client');
  if (fs.existsSync(clientDist)) {
    app.use(express.static(clientDist));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api') || req.path.startsWith('/mcp')) {
        next();
        return;
      }
      res.sendFile(path.join(clientDist, 'index.html'));
    });
  }

  return app;
}

function handleCommerceError(err: unknown, res: Response) {
  if (err instanceof CommerceError) {
    res.status(err.statusCode).json({ error: err.code, message: err.message });
    return;
  }
  res.status(500).json({
    error: 'INTERNAL_ERROR',
    message: err instanceof Error ? err.message : String(err),
  });
}

// Start server if run directly
const isDirectRun =
  process.argv[1] &&
  (process.argv[1].endsWith('index.ts') || process.argv[1].endsWith('index.js'));

if (isDirectRun) {
  const port = Number(process.env.PORT ?? 3000);
  const app = createApp();
  app.listen(port, () => {
    console.log(`Twiggy & Genie server running at http://localhost:${port}`);
    console.log(`MCP endpoint (Streamable HTTP) at http://localhost:${port}/mcp`);
  });
}
