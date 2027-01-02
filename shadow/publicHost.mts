// The public origin is a deployment choice, never supplied by the HTTP client.
// Railway keeps the technical hostname even behind the existing domain gateway.
export const rootHost = 'ligalap.ru';
export const productionHost = 'www.' + rootHost;
export const railwayHost = 'll-shadow-production.up.railway.app';
export const releaseBranch = 'release/ligalap-v2-cutover';

export function production(env: NodeJS.ProcessEnv) {
  return env.V2_PUBLIC_HOST === productionHost &&
    env.RAILWAY_PUBLIC_DOMAIN === railwayHost && env.SHADOW_PUBLIC_HOST === railwayHost &&
    env.RAILWAY_SERVICE_NAME === 'll-shadow' && env.RAILWAY_PROJECT_NAME === 'breeders-platform' &&
    env.RAILWAY_ENVIRONMENT_NAME === 'production' && env.RAILWAY_GIT_BRANCH === releaseBranch &&
    env.SHADOW_MODE === 'mirror' && env.V2_SETTINGS === 'local' && env.SHADOW_IMPORT === 'off';
}

export function publicHost(env: NodeJS.ProcessEnv) {
  if (!env.V2_PUBLIC_HOST) return env.RAILWAY_PUBLIC_DOMAIN;
  if (!production(env)) throw Error('V2_PUBLIC_HOST');
  return productionHost;
}

export function paymentOrigin(env: NodeJS.ProcessEnv) {
  return 'https://' + (env.V2_PUBLIC_HOST ? publicHost(env) : railwayHost);
}

export function paymentLink(value: unknown, env: NodeJS.ProcessEnv) {
  const prefix = paymentOrigin(env) + '/v2/pay/';
  return typeof value === 'string' && value.startsWith(prefix) &&
    /^[A-Za-z0-9_-]{43}$/.test(value.slice(prefix.length));
}
