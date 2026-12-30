import { Elysia } from 'elysia';
import { type HealthDeps, createHealth } from './health';

export type { HealthDeps };

const respondNoFavicon = () =>
  new Response(null, {
    status: 204,
    headers: { 'cache-control': 'public, max-age=86400' },
  });

export function createSystem(healthDeps: HealthDeps) {
  return new Elysia({ name: 'system-routes' })
    .get('/favicon.ico', { detail: { hide: true } }, respondNoFavicon)
    .head('/favicon.ico', { detail: { hide: true } }, respondNoFavicon)
    .use(createHealth(healthDeps));
}
