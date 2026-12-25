import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { Router, Response } from 'express';
import express from 'express';
import { z } from 'zod';
import { requireAuth, type AuthedRequest, type UserProfile } from './auth.js';
import {
  addToCart,
  cancelOrder,
  CommerceError,
  getMenu,
  placeOrder,
  previewOrder,
  searchRestaurants,
  trackOrder,
  viewCart,
} from './commerce.js';

function toolSuccess(data: unknown) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }],
  };
}

function toolError(err: unknown) {
  const payload =
    err instanceof CommerceError
      ? { error: err.code, message: err.message }
      : { error: 'INTERNAL_ERROR', message: err instanceof Error ? err.message : String(err) };
  return {
    isError: true,
    content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }],
  };
}

export function createUserMcpServer(user: UserProfile): McpServer {
  const server = new McpServer({
    name: 'twiggy-mcp',
    version: '1.0.0',
  });

  server.registerTool(
    'search_restaurants',
    {
      title: 'Search Restaurants',
      description:
        'Search open restaurants in a city with filters for cuisine, veg, max price, rating, and delivery ETA.',
      inputSchema: {
        city: z.string().optional().describe('City name (defaults to user city)'),
        query: z.string().optional().describe('Search keyword for restaurant, cuisine, or dish'),
        cuisine: z.string().optional().describe('Cuisine filter, e.g. South Indian, Biryani, Chinese'),
        veg_only: z.boolean().optional().describe('Only restaurants with vegetarian dishes'),
        max_price: z.number().optional().describe('Maximum dish price in INR'),
        min_rating: z.number().optional().describe('Minimum restaurant rating (1-5)'),
        max_eta_minutes: z.number().optional().describe('Maximum delivery ETA in minutes'),
        only_open: z.boolean().optional().describe('Filter to open restaurants (default true)'),
        limit: z.number().optional().describe('Max results to return (default 15)'),
      },
    },
    async (args) => {
      try {
        const results = searchRestaurants(user, args);
        return toolSuccess({
          city: args.city ?? user.city,
          count: results.length,
          restaurants: results,
        });
      } catch (err) {
        return toolError(err);
      }
    }
  );

  server.registerTool(
    'get_menu',
    {
      title: 'Get Restaurant Menu',
      description:
        'Get the menu and ETA for a restaurant by restaurant_id, with optional price/spice/safe_only filters.',
      inputSchema: {
        restaurant_id: z.string().describe('Restaurant ID (e.g. R001)'),
        max_price: z.number().optional().describe('Maximum dish price in INR'),
        min_spice: z.number().optional().describe('Minimum spice level (1-5)'),
        max_spice: z.number().optional().describe('Maximum spice level (1-5)'),
        query: z.string().optional().describe('Filter dishes by name'),
        safe_only: z
          .boolean()
          .optional()
          .describe('Only return dishes compatible with user diet and free of user allergens'),
      },
    },
    async (args) => {
      try {
        const { restaurant_id, ...filters } = args;
        const menu = getMenu(user, restaurant_id, filters);
        return toolSuccess(menu);
      } catch (err) {
        return toolError(err);
      }
    }
  );

  server.registerTool(
    'add_to_cart',
    {
      title: 'Add To Cart',
      description:
        'Add or update a dish in the user cart. Enforces diet, allergen, and open-restaurant guardrails.',
      inputSchema: {
        dish_id: z.string().describe('Dish ID (e.g. D0001)'),
        quantity: z.number().int().optional().describe('Quantity to add (default 1; <=0 removes)'),
        set_quantity: z
          .boolean()
          .optional()
          .describe('If true, sets exact quantity instead of incrementing'),
        replace_cart: z
          .boolean()
          .optional()
          .describe('If true, clears existing items from another restaurant'),
      },
    },
    async (args) => {
      try {
        const cart = addToCart(user, args.dish_id, args.quantity ?? 1, {
          setQuantity: args.set_quantity,
          replaceCart: args.replace_cart,
        });
        return toolSuccess(cart);
      } catch (err) {
        return toolError(err);
      }
    }
  );

  server.registerTool(
    'view_cart',
    {
      title: 'View Cart',
      description: 'View the current user cart, totals, ETA, and budget/high-value flags.',
      inputSchema: {},
    },
    async () => {
      try {
        return toolSuccess(viewCart(user));
      } catch (err) {
        return toolError(err);
      }
    }
  );

  server.registerTool(
    'preview_order',
    {
      title: 'Preview Order',
      description:
        'Preview the current cart and generate a short-lived confirmation_id required by place_order.',
      inputSchema: {},
    },
    async () => {
      try {
        return toolSuccess(previewOrder(user));
      } catch (err) {
        return toolError(err);
      }
    }
  );

  server.registerTool(
    'place_order',
    {
      title: 'Place Order',
      description:
        'Place the order. Requires a valid, unexpired confirmation_id from preview_order. Orders above ₹2,000 also require high_value_confirmed=true.',
      inputSchema: {
        confirmation_id: z.string().describe('Confirmation ID returned by preview_order'),
        high_value_confirmed: z
          .boolean()
          .optional()
          .describe('Explicit confirmation required when order total exceeds ₹2,000'),
      },
    },
    async (args) => {
      try {
        const order = placeOrder(user, args.confirmation_id, args.high_value_confirmed ?? false);
        return toolSuccess(order);
      } catch (err) {
        return toolError(err);
      }
    }
  );

  server.registerTool(
    'track_order',
    {
      title: 'Track Order',
      description: 'Track an order status and ETA by order_id.',
      inputSchema: {
        order_id: z.string().describe('Order ID returned by place_order'),
      },
    },
    async (args) => {
      try {
        return toolSuccess(trackOrder(user, args.order_id));
      } catch (err) {
        return toolError(err);
      }
    }
  );

  server.registerTool(
    'cancel_order',
    {
      title: 'Cancel Order',
      description: 'Cancel an order if it has not yet gone out for delivery.',
      inputSchema: {
        order_id: z.string().describe('Order ID to cancel'),
      },
    },
    async (args) => {
      try {
        return toolSuccess(cancelOrder(user, args.order_id));
      } catch (err) {
        return toolError(err);
      }
    }
  );

  return server;
}

export function createMcpRouter(): Router {
  const router = express.Router();
  router.use(requireAuth);

  router.post('/', async (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const server = createUserMcpServer(user);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });

    res.on('close', () => {
      transport.close().catch(() => {});
      server.close().catch(() => {});
    });

    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: '2.0',
          error: {
            code: -32603,
            message: err instanceof Error ? err.message : 'Internal MCP error',
          },
          id: null,
        });
      }
    }
  });

  router.get('/', (_req, res) => {
    res.status(405).json({ error: 'Method not allowed on stateless /mcp endpoint; use POST.' });
  });

  router.delete('/', (_req, res) => {
    res.status(200).json({ ok: true });
  });

  return router;
}
