import { chooseEnvironment } from './environment';

const prod = {
  id: 'p',
  name: 'prod',
  baseUrl: 'https://api.example.com',
  isDefault: true,
};
const staging = {
  id: 's',
  name: 'staging',
  baseUrl: 'https://staging.example.com',
  isDefault: false,
};

describe('chooseEnvironment', () => {
  it('uses the explicit, then pinned, then default environment', () => {
    expect(chooseEnvironment([prod, staging], 's', undefined)).toEqual({
      ok: true,
      environment: staging,
    });
    expect(chooseEnvironment([prod, staging], undefined, 's')).toEqual({
      ok: true,
      environment: staging,
    });
    expect(chooseEnvironment([staging, prod], undefined, null)).toEqual({
      ok: true,
      environment: prod,
    });
  });

  it('refuses another environment than the pinned one', () => {
    expect(chooseEnvironment([prod, staging], 'p', 's')).toEqual({
      ok: false,
      code: 'ENVIRONMENT_NOT_ALLOWED',
    });
  });

  it('reports a missing or foreign environment', () => {
    expect(chooseEnvironment([], undefined, undefined)).toEqual({
      ok: false,
      code: 'NO_ENVIRONMENT',
    });
    expect(chooseEnvironment([prod], 'other', undefined)).toEqual({
      ok: false,
      code: 'NO_ENVIRONMENT',
    });
  });
});
