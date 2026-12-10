import type { NestExpressApplication } from '@nestjs/platform-express';
import { clientFor, newUser, useHs256Auth } from './auth-helpers';
import { createTestApp } from './test-app';

// Own file: configuration is read once per test file's module registry.
describe('Demo project on a private public URL (S16)', () => {
  let app: NestExpressApplication;
  const saved = new Map<string, string | undefined>();

  beforeAll(async () => {
    for (const [name, value] of Object.entries({
      PUBLIC_API_URL: 'http://localhost:3999',
      OUTBOUND_ALLOW_PRIVATE: 'false',
    })) {
      saved.set(name, process.env[name]);
      process.env[name] = value;
    }
    useHs256Auth();
    app = await createTestApp();
  });

  afterAll(async () => {
    await app.close();
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  it('refuses with a hint instead of creating a project tools can’t call', async () => {
    let owner = await clientFor(app, newUser('demo-private'));
    const ws = await owner.signIn();
    owner = await clientFor(app, owner.user, ws);
    const res = await owner.post('/onboarding/demo-project').expect(400);
    expect(res.body.code).toBe('DEMO_UNAVAILABLE');
    expect(res.body.hint).toContain('OUTBOUND_ALLOW_PRIVATE');
    expect((await owner.get('/projects').expect(200)).body.items).toEqual([]);
  });
});
