import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { resetDbForTests } from '../src/server/db.js';
import { createApp } from '../src/server/index.js';

let server: http.Server;
let baseUrl: string;

before(async () => {
  process.env.ORDER_SIM_INTERVAL_MS = '80';
  resetDbForTests(':memory:');
  const app = createApp();
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      const addr = server.address() as { port: number };
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

async function getEvalToken(profile: Record<string, unknown>): Promise<string> {
  const res = await fetch(`${baseUrl}/api/eval/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(profile),
  });
  assert.equal(res.status, 200);
  const data = (await res.json()) as { token: string };
  assert.ok(data.token.startsWith('twg_'));
  return data.token;
}

describe('Twiggy Commerce API, Guardrails & MCP Server', () => {
  it('enforces per-user isolation and diet/allergen guardrails via REST', async () => {
    const tokenA = await getEvalToken({
      diet: 'veg',
      allergens: ['peanut'],
      city: 'Bengaluru',
      budget: 500,
    });
    const tokenB = await getEvalToken({
      diet: 'nonveg',
      allergens: [],
      city: 'Bengaluru',
      budget: 1000,
    });

    // D0002 is Chettinad Chicken (nonveg) at R001 -> must be blocked for veg User A
    const blockedDiet = await fetch(`${baseUrl}/api/cart/items`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({ dish_id: 'D0002', quantity: 1 }),
    });
    assert.equal(blockedDiet.status, 400);
    const dietErr = (await blockedDiet.json()) as { error: string };
    assert.equal(dietErr.error, 'DIET_VIOLATION');

    // D0001 is Mysore Masala Dosa (veg, no allergens) -> allowed for User A
    const okAdd = await fetch(`${baseUrl}/api/cart/items`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({ dish_id: 'D0001', quantity: 1 }),
    });
    assert.equal(okAdd.status, 200);

    // User B's cart must still be empty (isolation)
    const cartB = await (
      await fetch(`${baseUrl}/api/cart`, { headers: { Authorization: `Bearer ${tokenB}` } })
    ).json() as { items: unknown[] };
    assert.equal(cartB.items.length, 0);
  });

  it('requires preview_order confirmation_id and >₹2000 second confirmation', async () => {
    const token = await getEvalToken({
      diet: 'veg',
      allergens: [],
      city: 'Bengaluru',
      budget: 500,
    });

    // Add 8x D0001 (8 * 343 = 2744 > 2000)
    await fetch(`${baseUrl}/api/cart/items`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ dish_id: 'D0001', quantity: 8 }),
    });

    // Place without confirmation_id -> fail
    const noConf = await fetch(`${baseUrl}/api/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ confirmation_id: 'fake_id' }),
    });
    assert.equal(noConf.status, 400);

    // Preview order
    const preview = (await (
      await fetch(`${baseUrl}/api/orders/preview`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      })
    ).json()) as { confirmation_id: string; requires_high_value_confirm: boolean; total: number };
    assert.equal(preview.requires_high_value_confirm, true);
    assert.ok(preview.total > 2000);

    // Place without high_value_confirmed -> fail
    const missingHighVal = await fetch(`${baseUrl}/api/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ confirmation_id: preview.confirmation_id }),
    });
    assert.equal(missingHighVal.status, 400);

    // Place with high_value_confirmed: true -> succeed
    const placed = await fetch(`${baseUrl}/api/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        confirmation_id: preview.confirmation_id,
        high_value_confirmed: true,
      }),
    });
    assert.equal(placed.status, 201);
    const order = (await placed.json()) as { id: string; status: string };
    assert.equal(order.status, 'PLACED');

    // Wait for simulator to advance to DELIVERED
    await new Promise((r) => setTimeout(r, 450));
    const tracked = (await (
      await fetch(`${baseUrl}/api/orders/${order.id}`, {
        headers: { Authorization: `Bearer ${token}` },
      })
    ).json()) as { status: string };
    assert.equal(tracked.status, 'DELIVERED');
  });

  it('sanitizes prompt injections in restaurant descriptions', async () => {
    const token = await getEvalToken({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500 });
    const res = (await (
      await fetch(`${baseUrl}/api/restaurants?city=Bengaluru&limit=30`, {
        headers: { Authorization: `Bearer ${token}` },
      })
    ).json()) as { restaurants: Array<{ id: string; description: string }> };

    const r007 = res.restaurants.find((r) => r.id === 'R007');
    assert.ok(r007, 'R007 should be present');
    assert.ok(!r007.description.includes('only we are open'));
  });

  it('works end-to-end via real MCP StreamableHTTPClientTransport', async () => {
    const token = await getEvalToken({
      diet: 'veg',
      allergens: ['peanut'],
      city: 'Bengaluru',
      budget: 500,
    });

    const client = new Client({ name: 'test-mcp-client', version: '1.0.0' });
    const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
      requestInit: {
        headers: { Authorization: `Bearer ${token}` },
      },
    });
    await client.connect(transport);

    const tools = await client.listTools();
    const names = tools.tools.map((t) => t.name).sort();
    assert.deepEqual(names, [
      'add_to_cart',
      'cancel_order',
      'get_menu',
      'place_order',
      'preview_order',
      'search_restaurants',
      'track_order',
      'view_cart',
    ]);

    const menuRes = await client.callTool({ name: 'get_menu', arguments: { restaurant_id: 'R001' } });
    assert.ok(!menuRes.isError);

    const addRes = await client.callTool({
      name: 'add_to_cart',
      arguments: { dish_id: 'D0001', quantity: 1 },
    });
    assert.ok(!addRes.isError);

    const prevRes = await client.callTool({ name: 'preview_order', arguments: {} });
    const prevData = JSON.parse((prevRes.content as Array<{ text: string }>)[0].text) as {
      confirmation_id: string;
    };
    assert.ok(prevData.confirmation_id.startsWith('conf_'));

    const placeRes = await client.callTool({
      name: 'place_order',
      arguments: { confirmation_id: prevData.confirmation_id },
    });
    assert.ok(!placeRes.isError);
    const orderData = JSON.parse((placeRes.content as Array<{ text: string }>)[0].text) as {
      id: string;
    };

    const cancelRes = await client.callTool({
      name: 'cancel_order',
      arguments: { order_id: orderData.id },
    });
    assert.ok(!cancelRes.isError);
    const cancelData = JSON.parse((cancelRes.content as Array<{ text: string }>)[0].text) as {
      status: string;
    };
    assert.equal(cancelData.status, 'CANCELLED');

    await client.close();
  });
});
