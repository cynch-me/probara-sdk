/**
 * What the page tells about where an event happened: the browser, the OS, the device, the culture,
 * when the page started, and the page.
 */
import { withTestContext, type ProbaraEvent } from '@probara/error-core';
import { parseUserAgent, redactString } from '@probara/vis-capture';

type Context = Record<string, unknown>;

/** What the browser tells about the device: cores, memory, screen and orientation. */
function deviceOf(family: string | undefined): Context {
  const device: Context = family === undefined ? {} : { family };
  const memory = (navigator as { deviceMemory?: unknown }).deviceMemory;
  if (typeof memory === 'number') device['memory_size'] = memory * 1024 ** 3;
  if (typeof navigator.hardwareConcurrency === 'number') {
    device['processor_count'] = navigator.hardwareConcurrency;
  }
  if (typeof screen !== 'undefined') {
    device['screen_resolution'] = `${String(screen.width)}x${String(screen.height)}`;
    device['orientation'] = screen.width >= screen.height ? 'landscape' : 'portrait';
  }
  if (typeof devicePixelRatio === 'number') device['screen_density'] = devicePixelRatio;
  return device;
}

/** The locale, time zone and calendar the page formats dates with. */
export function cultureContext(): Context | undefined {
  try {
    const { locale, timeZone, calendar } = Intl.DateTimeFormat().resolvedOptions();
    return { locale, timezone: timeZone, calendar };
  } catch {
    return undefined;
  }
}

/** The `browser`, `os`, `device`, `culture` and `app` contexts of this page. */
export function browserContexts(): Record<string, Context> {
  const contexts: Record<string, Context> = {};
  let family: string | undefined;
  try {
    const { browser, os, device } = parseUserAgent(navigator.userAgent);
    if (browser !== undefined) contexts['browser'] = { ...browser };
    if (os !== undefined) contexts['os'] = { ...os };
    family = device;
  } catch {
    family = undefined;
  }
  try {
    const device = deviceOf(family);
    if (Object.keys(device).length > 0) contexts['device'] = device;
  } catch {
    if (family !== undefined) contexts['device'] = { family };
  }
  const culture = cultureContext();
  if (culture !== undefined) contexts['culture'] = culture;
  if (typeof performance !== 'undefined' && typeof performance.timeOrigin === 'number') {
    contexts['app'] = { app_start_time: new Date(performance.timeOrigin).toISOString() };
  }
  return contexts;
}

/**
 * `event` with the test a Probara reporter set on the page (`globalThis.__PROBARA_TEST_CONTEXT__`)
 * as `contexts.probara_test`, read when the event is built: a test runs after the SDK starts.
 */
export function withTestRun(event: ProbaraEvent): ProbaraEvent {
  return withTestContext(
    event,
    (globalThis as { __PROBARA_TEST_CONTEXT__?: unknown }).__PROBARA_TEST_CONTEXT__,
  );
}

/** `event` with the page's contexts and its request: the page URL, secrets redacted. */
export function withPage(
  event: ProbaraEvent,
  contexts: Record<string, Record<string, unknown>>,
): ProbaraEvent {
  const out: ProbaraEvent = { ...event, contexts: { ...contexts, ...event.contexts } };
  if (out.request === undefined) {
    try {
      out.request = {
        url: redactString(location.href),
        headers: { 'User-Agent': navigator.userAgent },
      };
    } catch {
      // No page to read.
    }
  }
  return out;
}
