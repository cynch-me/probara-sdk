/** The spans and errors of Nest applications on Express, over real sockets. */
import '../register.js';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import 'reflect-metadata';
import {
  Catch,
  Controller,
  Get,
  HttpException,
  Module,
  Param,
  UseFilters,
  UseGuards,
  UseInterceptors,
  type ArgumentsHost,
  type CallHandler,
  type ExecutionContext,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { Response } from 'express';
import { describe, expect, it } from 'vitest';
import { sdkFixture } from '../../test/fixture.js';
import { attribute, eventsSent, fetchRaw, getRaw, segmentsSent, tree } from '../../test/spans.js';
import * as Probara from '../index.js';

const sdk = sdkFixture();

class SessionGuard {
  canActivate(context: ExecutionContext): boolean {
    return context.getHandler().name !== 'secret';
  }
}

class TimingInterceptor {
  async intercept(_context: ExecutionContext, next: CallHandler) {
    await new Promise((resolve) => setTimeout(resolve, 5));
    return next.handle();
  }
}

class NumberPipe {
  transform(value: string): number {
    return Number(value);
  }
}

class Teapot extends Error {}

class TeapotFilter {
  catch(_error: unknown, host: ArgumentsHost): void {
    host.switchToHttp().getResponse<Response>().status(418).send('teapot');
  }
}
Catch(Teapot)(TeapotFilter);

class Cats {
  async find(id: number): Promise<string> {
    await Probara.startSpan({ name: 'load cat', op: 'db' }, () => Promise.resolve());
    return `cat ${String(id + 1)}`;
  }
  fail(): never {
    throw new Error('declined');
  }
  missing(): never {
    throw new HttpException('no such cat', 404);
  }
  brew(): never {
    throw new Teapot('short and stout');
  }
  secret(): string {
    return 'secret';
  }
}

function decorate(name: keyof Cats, ...decorators: MethodDecorator[]): void {
  const descriptor = Object.getOwnPropertyDescriptor(Cats.prototype, name);
  for (const decorator of decorators) {
    decorator(Cats.prototype, name, descriptor as PropertyDescriptor);
  }
}
Param('id', NumberPipe)(Cats.prototype, 'find', 0);
decorate('find', Get(':id'), UseGuards(SessionGuard), UseInterceptors(TimingInterceptor));
decorate('fail', Get(':id/fail'));
decorate('missing', Get(':id/missing'));
decorate('brew', Get(':id/brew'), UseFilters(TeapotFilter));
decorate('secret', Get(':id/secret'), UseGuards(SessionGuard));
Controller('cats')(Cats);

const App = class App {
  readonly name = 'cats';
};
Module({ controllers: [Cats] })(App);

describe('Nest', () => {
  const application = async (): Promise<string> => {
    const app = await NestFactory.create(App, { logger: false });
    await app.listen(0, '127.0.0.1');
    sdk.after(() => app.close());
    const server = app.getHttpServer() as Server;
    return `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  };
  const only = Probara.expressIntegration({ ignoreLayersType: ['middleware'] });

  it('records its guards, interceptors, pipes and handler inside the route of the request', async () => {
    sdk.init({ integrations: [only] });
    const origin = await application();
    expect(await getRaw(`${origin}/cats/6`)).toBe('cat 7');
    const spans = await segmentsSent(sdk.ingest, 2);
    expect(tree(spans)).toEqual([
      'function Create Nest App',
      'http.server GET /cats/:id',
      '  handler /cats/:id',
      '    function Cats.find',
      '      middleware SessionGuard',
      '      middleware TimingInterceptor',
      '      handler find',
      '        middleware NumberPipe',
      '        db load cat',
      '      middleware Interceptors - After Route',
    ]);
    const by = (name: string) => spans.find((span) => span.name === name);
    expect(attribute(by('Cats.find'), 'sentry.origin')).toBe('auto.http.nestjs');
    expect(attribute(by('Cats.find'), 'nestjs.type')).toBe('request_context');
    expect(attribute(by('Cats.find'), 'nestjs.controller')).toBe('Cats');
    expect(attribute(by('Cats.find'), 'nestjs.callback')).toBe('find');
    expect(attribute(by('SessionGuard'), 'sentry.origin')).toBe('auto.middleware.nestjs.guard');
    expect(attribute(by('NumberPipe'), 'sentry.origin')).toBe('auto.middleware.nestjs.pipe');
    const interceptor = by('TimingInterceptor');
    expect(attribute(interceptor, 'sentry.origin')).toBe('auto.middleware.nestjs.interceptor');
    const before = (interceptor?.end_timestamp ?? 0) - (interceptor?.start_timestamp ?? 0);
    expect(before).toBeGreaterThan(0.003);
  });

  it('records the filter that answers an error, and sends only what no filter does', async () => {
    sdk.init({ integrations: [only] });
    const origin = await application();
    expect((await fetchRaw(`${origin}/cats/7/missing`)).status).toBe(404);
    expect((await fetchRaw(`${origin}/cats/7/brew`)).status).toBe(418);
    expect((await fetchRaw(`${origin}/cats/7/secret`)).status).toBe(403);
    expect((await fetchRaw(`${origin}/cats/7/fail`)).status).toBe(500);
    const spans = await segmentsSent(sdk.ingest, 5);
    const filter = spans.find((span) => span.name === 'TeapotFilter');
    expect(attribute(filter, 'sentry.origin')).toBe('auto.middleware.nestjs.exception_filter');
    const events = await eventsSent(sdk.ingest);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      transaction: 'GET /cats/:id/fail',
      exception: {
        values: [
          {
            value: 'declined',
            mechanism: { type: 'auto.http.nestjs.global_filter', handled: false },
          },
        ],
      },
    });
    const failed = spans.find((span) => span.name === 'Cats.fail');
    expect(failed?.status).toBe('error');
    expect(events[0]?.contexts?.['trace']).toMatchObject({ trace_id: failed?.trace_id });
  });
});
