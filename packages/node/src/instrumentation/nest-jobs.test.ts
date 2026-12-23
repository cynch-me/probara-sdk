/** What Nest runs outside of requests: scheduled methods, listeners of events and processors of jobs. */
import '../register.js';
import 'reflect-metadata';
import { BullModule, Processor, WorkerHost, getQueueToken } from '@nestjs/bullmq';
import { Module, type ModuleMetadata, type Type } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { EventEmitter2, EventEmitterModule, OnEvent } from '@nestjs/event-emitter';
import { Cron, Interval, ScheduleModule, SchedulerRegistry } from '@nestjs/schedule';
import type { Queue } from 'bullmq';
import { describe, expect, it } from 'vitest';
import { sdkFixture } from '../../test/fixture.js';
import { startBull } from '../../test/servers/bull.js';
import { attribute, checkInsSent, eventsSent, segmentsSent, tree } from '../../test/spans.js';
import * as Probara from '../index.js';

const sdk = sdkFixture();

function decorate(target: Type, name: string, decorator: MethodDecorator): void {
  const prototype = target.prototype as object;
  const descriptor = Object.getOwnPropertyDescriptor(prototype, name) as PropertyDescriptor;
  decorator(prototype, name, descriptor);
}

const work = () => {
  Probara.startSpan({ name: 'work', op: 'test' }, () => undefined);
};

async function application(metadata: ModuleMetadata) {
  const App = class App {
    readonly name = 'jobs';
  };
  Module(metadata)(App);
  const app = await NestFactory.createApplicationContext(App, { logger: false });
  sdk.after(() => app.close());
  return app;
}

describe('Nest outside of requests', () => {
  it('records each run of a scheduled method in a trace of its own, and sends its error', async () => {
    let interval = 0;
    class Reports {
      send(): Promise<void> {
        work();
        return Promise.reject(new Error('no printer'));
      }
      poll(): void {
        if (interval++ === 0) work();
      }
    }
    decorate(Reports, 'send', Cron('0 0 1 1 *', { name: 'reports' }));
    decorate(Reports, 'poll', Interval(1));
    sdk.init({ integrations: [Probara.cronIntegration()] });
    const app = await application({ imports: [ScheduleModule.forRoot()], providers: [Reports] });
    await app.get(SchedulerRegistry).getCronJob('reports').fireOnTick();
    const checkIns = await checkInsSent(sdk.ingest, 2);
    const lines = tree(await segmentsSent(sdk.ingest, 3)).join('\n');
    expect(lines).toContain('function reports\n  function Reports.send\n    test work');
    expect(lines).toContain('\nfunction Reports.poll\n  test work');
    expect(checkIns.map(({ status }) => status)).toEqual(['in_progress', 'error']);
    const events = await eventsSent(sdk.ingest);
    expect(events).toMatchObject([
      {
        exception: {
          values: [{ value: 'no printer', mechanism: { type: 'auto.function.nestjs.schedule' } }],
        },
      },
    ]);
  });

  it('records the listener of an event inside what emitted it, and sends its error', async () => {
    class Mailer {
      welcome(user: string): string {
        work();
        return user;
      }
      fail(): never {
        throw new Error('mailbox full');
      }
    }
    decorate(Mailer, 'welcome', OnEvent('user.created'));
    decorate(Mailer, 'fail', OnEvent('user.deleted'));
    sdk.init();
    const app = await application({ imports: [EventEmitterModule.forRoot()], providers: [Mailer] });
    const events = app.get(EventEmitter2);
    const answers = await Probara.startSpan({ name: 'sign up', op: 'test' }, () =>
      events.emitAsync('user.created', 'ada'),
    );
    expect(answers).toEqual(['ada']);
    await events.emitAsync('user.deleted');
    const spans = await segmentsSent(sdk.ingest, 2);
    expect(tree(spans)).toEqual([
      'test sign up',
      '  event.nestjs event user.created',
      '    test work',
      'event.nestjs event user.deleted',
    ]);
    const listener = spans.find(({ name }) => name === 'event user.created');
    expect(attribute(listener, 'sentry.origin')).toBe('auto.event.nestjs');
    expect(attribute(listener, 'code.function.name')).toBe('Mailer.welcome');
    const [event] = await eventsSent(sdk.ingest);
    expect(event?.exception?.values[0]).toMatchObject({
      value: 'mailbox full',
      mechanism: { type: 'auto.event.nestjs', handled: false },
    });
  });

  it.each([
    ['by itself', () => []],
    ['with the integration of BullMQ', () => [Probara.bullmqIntegration()]],
  ])('records each job of a processor once, %s, and sends its error', async (_label, more) => {
    class Mail extends WorkerHost {
      process(): Promise<never> {
        work();
        return Promise.reject(new Error('no such address'));
      }
    }
    Processor('mail')(Mail);
    sdk.init({ integrations: more() });
    const server = await startBull();
    const app = await application({
      imports: [
        BullModule.forRoot({ connection: { host: '127.0.0.1', port: server.port } }),
        BullModule.registerQueue({ name: 'mail' }),
      ],
      providers: [Mail],
    });
    sdk.after(() => {
      server.close();
    });
    await app.get<Queue>(getQueueToken('mail')).add('welcome', { to: 'ada' });
    const [event] = await eventsSent(sdk.ingest);
    expect(event?.exception?.values[0]).toMatchObject({
      value: 'no such address',
      mechanism: { type: 'auto.queue.nestjs.bullmq', handled: false },
    });
    const spans = await segmentsSent(sdk.ingest);
    expect(tree(spans)).toEqual(['queue.process process mail', '  test work']);
  });
});
