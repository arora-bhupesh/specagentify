import { demoReachable } from './demo-project.service';

describe('demoReachable', () => {
  const resolvesTo =
    (...addresses: string[]) =>
    () =>
      Promise.resolve(addresses);

  it('allows anything when private targets are allowed', async () => {
    expect(await demoReachable('http://localhost:3000/x', true)).toBe(true);
  });

  it('refuses localhost and private address literals', async () => {
    for (const url of [
      'http://localhost:3000',
      'http://api.localhost',
      'http://127.0.0.1:3000',
      'http://10.0.0.5',
      'http://[::1]:3000',
    ]) {
      expect(await demoReachable(url, false)).toBe(false);
    }
    expect(await demoReachable('https://93.184.215.14', false)).toBe(true);
  });

  it('resolves names and refuses any private answer', async () => {
    expect(
      await demoReachable(
        'https://api.example.com',
        false,
        resolvesTo('93.184.215.14'),
      ),
    ).toBe(true);
    expect(
      await demoReachable(
        'https://api.example.com',
        false,
        resolvesTo('93.184.215.14', '10.1.2.3'),
      ),
    ).toBe(false);
    expect(
      await demoReachable('https://api.example.com', false, () =>
        Promise.reject(new Error('ENOTFOUND')),
      ),
    ).toBe(true);
  });
});
