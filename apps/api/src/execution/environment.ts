export type EnvironmentChoice = {
  id: string;
  name: string;
  baseUrl: string;
  isDefault: boolean;
};

export type EnvironmentDecision =
  | { ok: true; environment: EnvironmentChoice }
  | { ok: false; code: 'NO_ENVIRONMENT' | 'ENVIRONMENT_NOT_ALLOWED' };

/**
 * Which environment a call goes to: the explicit one (must be the project's),
 * else the API key's pinned one, else the project default. A key pinned to an
 * environment can't be sent elsewhere.
 */
export function chooseEnvironment(
  environments: readonly EnvironmentChoice[],
  requested: string | undefined,
  pinned: string | null | undefined,
): EnvironmentDecision {
  if (pinned && requested && requested !== pinned) {
    return { ok: false, code: 'ENVIRONMENT_NOT_ALLOWED' };
  }
  const wanted = requested ?? pinned;
  const environment = wanted
    ? environments.find((env) => env.id === wanted)
    : (environments.find((env) => env.isDefault) ?? environments[0]);
  return environment
    ? { ok: true, environment }
    : { ok: false, code: 'NO_ENVIRONMENT' };
}
