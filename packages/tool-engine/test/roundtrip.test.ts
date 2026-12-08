import { describe, expect, it } from 'vitest';
import { buildHttpRequest } from '../src';
import { FIXTURES, generate, toolByRef } from './helpers';

const BASE = 'https://api.example.com/v1';

describe.each(FIXTURES)('argMap integrity — %s', (name) => {
  const { tools } = generate(name);

  it('generates tools', () => {
    expect(tools.length).toBeGreaterThan(0);
  });

  it('maps every MCP argument to exactly one binding (and nothing else)', () => {
    for (const t of tools) {
      const props = Object.keys(
        (t.mcpInputSchema.properties as Record<string, unknown>) ?? {},
      );
      const args = t.argMap.map((b) => b.arg);
      expect(new Set(args).size, `${t.sourceOperationRef} has duplicate bindings`).toBe(
        args.length,
      );
      expect([...args].sort(), `${t.sourceOperationRef}`).toEqual([...props].sort());
    }
  });

  it('declares required args consistently with the schema', () => {
    for (const t of tools) {
      const required = new Set(
        (t.mcpInputSchema.required as string[] | undefined) ?? [],
      );
      for (const b of t.argMap) {
        expect(required.has(b.arg), `${t.sourceOperationRef} ${b.arg}`).toBe(
          b.required === true,
        );
      }
    }
  });

  it('uses unique, host-safe wire names', () => {
    const wires = tools.map((t) => t.wireName);
    expect(new Set(wires).size).toBe(wires.length);
    for (const w of wires) expect(w).toMatch(/^[A-Za-z0-9_]{1,64}$/);
    const names = tools.map((t) => t.canonicalName);
    expect(new Set(names).size).toBe(names.length);
  });
});

describe('buildHttpRequest reproduces the expected request (W1 regression)', () => {
  it('petstore: GET with query + header', () => {
    const t = toolByRef(generate('petstore-3.0').tools, 'GET /pets');
    const plan = buildHttpRequest(
      t,
      { limit: 10, status: ['available', 'sold'], 'X-Request-Id': 'r1' },
      BASE,
    );
    expect(plan).toEqual({
      method: 'GET',
      url: `${BASE}/pets?limit=10&status=available&status=sold`,
      headers: { 'x-request-id': 'r1' },
    });
  });

  it('petstore: flattened POST body', () => {
    const t = toolByRef(generate('petstore-3.0').tools, 'POST /pets');
    const plan = buildHttpRequest(
      t,
      { name: 'Rex', tag: null, birthDate: '2020-01-01T00:00:00Z' },
      BASE,
    );
    expect(plan.url).toBe(`${BASE}/pets`);
    expect(plan.body).toEqual({
      contentType: 'application/json',
      json: { name: 'Rex', tag: null, birthDate: '2020-01-01T00:00:00Z' },
    });
  });

  it('petstore: PUT with path arg + optional body', () => {
    const t = toolByRef(generate('petstore-3.0').tools, 'PUT /pets/{petId}');
    const plan = buildHttpRequest(t, { petId: 5, name: 'Max' }, BASE);
    expect(plan.url).toBe(`${BASE}/pets/5`);
    expect(plan.body).toEqual({
      contentType: 'application/json',
      json: { name: 'Max' },
    });
  });

  it('petstore: whole-body array', () => {
    const t = toolByRef(generate('petstore-3.0').tools, 'POST /orders/{orderId}/items');
    const plan = buildHttpRequest(t, { orderId: 'o/1', body: [{ sku: 'a' }] }, BASE);
    expect(plan.url).toBe(`${BASE}/orders/o%2F1/items`);
    expect(plan.body).toEqual({
      contentType: 'application/json',
      json: [{ sku: 'a' }],
    });
  });

  it('petstore: RPC cancel', () => {
    const t = toolByRef(
      generate('petstore-3.0').tools,
      'POST /orders/{orderId}/cancel',
    );
    expect(t.canonicalName).toBe('petstore.orders.cancel');
    const plan = buildHttpRequest(t, { orderId: 'o1', reason: 'late' }, BASE);
    expect(plan.url).toBe(`${BASE}/orders/o1/cancel`);
    expect(plan.body).toEqual({
      contentType: 'application/json',
      json: { reason: 'late' },
    });
  });

  it('swagger2: multi collectionFormat and form bodies', () => {
    const { tools } = generate('petstore-swagger2');
    const find = toolByRef(tools, 'GET /pet/findByStatus');
    expect(buildHttpRequest(find, { status: ['a', 'b'] }, BASE).url).toBe(
      `${BASE}/pet/findByStatus?status=a&status=b`,
    );

    const form = toolByRef(tools, 'POST /pet/{petId}');
    const plan = buildHttpRequest(
      form,
      { petId: 3, name: 'Rex', status: 'sold' },
      BASE,
    );
    expect(plan.url).toBe(`${BASE}/pet/3`);
    expect(plan.body).toEqual({
      contentType: 'application/x-www-form-urlencoded',
      form: 'name=Rex&status=sold',
    });
  });

  it('swagger2: body parameter flattened', () => {
    const t = toolByRef(generate('petstore-swagger2').tools, 'POST /pet');
    const plan = buildHttpRequest(t, { name: 'Rex', status: 'available' }, BASE);
    expect(plan.body).toEqual({
      contentType: 'application/json',
      json: { name: 'Rex', status: 'available' },
    });
  });

  it('github 3.1: comma-joined labels (explode=false) and path args with underscores', () => {
    const { tools } = generate('github-subset-3.1');
    const list = toolByRef(tools, 'GET /repos/{owner}/{repo}/issues');
    expect(
      buildHttpRequest(
        list,
        { owner: 'o', repo: 'r', labels: ['bug', 'help wanted'], per_page: 5 },
        BASE,
      ).url,
    ).toBe(`${BASE}/repos/o/r/issues?labels=bug%2Chelp%20wanted&per_page=5`);
    const patch = toolByRef(tools, 'PATCH /repos/{owner}/{repo}/issues/{issue_number}');
    const plan = buildHttpRequest(
      patch,
      { owner: 'o', repo: 'r', issue_number: 9, state: 'closed' },
      BASE,
    );
    expect(plan.url).toBe(`${BASE}/repos/o/r/issues/9`);
    expect(plan.body).toEqual({
      contentType: 'application/json',
      json: { state: 'closed' },
    });
  });

  it('github 3.1: body fields are required only because requestBody.required is true', () => {
    const { tools } = generate('github-subset-3.1');
    const create = toolByRef(tools, 'POST /repos/{owner}/{repo}/issues');
    expect(create.mcpInputSchema.required).toEqual(['owner', 'repo', 'title']);
    const patch = toolByRef(tools, 'PATCH /repos/{owner}/{repo}/issues/{issue_number}');
    expect(patch.mcpInputSchema.required).toEqual(['owner', 'repo', 'issue_number']);
  });

  it('form fixture: urlencoded login', () => {
    const t = toolByRef(generate('form-and-multipart').tools, 'POST /login');
    const plan = buildHttpRequest(
      t,
      { username: 'a', password: 'p w', scope: ['x', 'y'] },
      BASE,
    );
    expect(plan.body).toEqual({
      contentType: 'application/x-www-form-urlencoded',
      form: 'username=a&password=p%20w&scope=x&scope=y',
    });
  });
});
