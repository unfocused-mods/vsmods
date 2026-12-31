import { Hono } from 'hono';
import { game } from './api/game.ts';
import { headers, Refused, sameSite, whoIsAsking, type App } from './http.ts';
import type { Services } from './services.ts';

export function createApp(s: Services): Hono<App> {
  const app = new Hono<App>();
  app.use(async (c, next) => { c.set('s', s); c.set('me', null); return next(); });
  app.use(headers, sameSite, whoIsAsking);
  app.route('/', game);
  app.notFound((c) => c.text('Page not found.', 404));
  app.onError((e, c) => {
    if (e instanceof Refused) return c.text(e.message, e.status);
    console.error(e);
    return c.text('Something went wrong.', 500);
  });
  return app;
}
