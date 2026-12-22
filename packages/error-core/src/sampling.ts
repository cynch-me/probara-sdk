import type { Attributes, AttributeValue } from './attributes.js';
import { matches, type Pattern } from './filters.js';
import type { SamplingContext } from './options.js';
import { sampleRateOf } from './propagation.js';
import type { DynamicSamplingContext, PropagationContext } from './propagation.js';
import type { Scope } from './scope.js';
import type { IgnoreSpanRule } from './span.js';
import type { TelemetryHost } from './telemetry-host.js';

export interface SamplingDecision {
  sampled: boolean;
  /** The rate the decision was taken with, when known. */
  rate?: number;
}

function rateOf(answer: unknown): number {
  if (typeof answer === 'boolean') return answer ? 1 : 0;
  return typeof answer === 'number' && answer >= 0 && answer <= 1 ? answer : 0;
}

/** Whether the trace a first span starts or continues here is sent. */
export function decideSampling(
  host: TelemetryHost,
  scope: Scope,
  propagation: PropagationContext,
  span: { name: string; attributes: Attributes },
): SamplingDecision {
  const { options } = host;
  const { sampled: parentSampled, sampleRand } = propagation;
  const parentSampleRate = sampleRateOf(propagation.dsc);
  const inherited: SamplingDecision | undefined =
    parentSampled === undefined
      ? undefined
      : {
          sampled: parentSampled,
          ...(parentSampleRate === undefined ? {} : { rate: parentSampleRate }),
        };
  if (propagation.decided === true && inherited !== undefined) return inherited;
  if (options.tracesSampler !== undefined) {
    const request = scope.getRequest() ?? host.scopes.isolationOf(scope).getRequest();
    const context: SamplingContext = {
      name: span.name,
      attributes: { ...span.attributes },
      ...(parentSampled === undefined ? {} : { parentSampled }),
      ...(parentSampleRate === undefined ? {} : { parentSampleRate }),
      ...(request === undefined ? {} : { normalizedRequest: request }),
      ...(options.location === undefined ? {} : { location: options.location() }),
      inheritOrSampleWith: (fallback) =>
        parentSampleRate ?? (parentSampled === undefined ? fallback : Number(parentSampled)),
    };
    try {
      const rate = rateOf(options.tracesSampler(context));
      return { sampled: sampleRand < rate, rate };
    } catch {
      options.log?.('tracesSampler threw');
    }
  }
  if (inherited !== undefined) return inherited;
  const rate = rateOf(options.tracesSampleRate);
  return { sampled: sampleRand < rate, rate };
}

/** What the headers of a trace decided here say. */
export function decidedContext(
  host: TelemetryHost,
  propagation: PropagationContext,
  decision: SamplingDecision,
  span: { name: string; attributes: Attributes },
): DynamicSamplingContext {
  return {
    ...host.traceInfo(propagation.traceId),
    ...(span.attributes['sentry.segment.name.source'] === 'url' ? {} : { transaction: span.name }),
    sampled: String(decision.sampled),
    sample_rand: String(propagation.sampleRand),
    ...(decision.rate === undefined ? {} : { sample_rate: String(decision.rate) }),
  };
}

function attributeMatches(value: Attributes[string], expected: Pattern | AttributeValue): boolean {
  if (typeof value === 'string' && (typeof expected === 'string' || expected instanceof RegExp)) {
    return matches(value, [expected]);
  }
  return value === expected;
}

function ruleMatches(
  rule: IgnoreSpanRule,
  span: { name: string; attributes: Attributes },
): boolean {
  if (typeof rule === 'string' || rule instanceof RegExp) return matches(span.name, [rule]);
  const { name, op, attributes } = rule;
  if (name === undefined && op === undefined && attributes === undefined) return false;
  const ownOp = span.attributes['sentry.op'];
  return (
    (name === undefined || matches(span.name, [name])) &&
    (op === undefined || (typeof ownOp === 'string' && matches(ownOp, [op]))) &&
    Object.entries(attributes ?? {}).every(([key, expected]) =>
      attributeMatches(span.attributes[key], expected),
    )
  );
}

export function isIgnoredSpan(
  rules: readonly IgnoreSpanRule[] | undefined,
  span: { name: string; attributes: Attributes },
): boolean {
  return rules?.some((rule) => ruleMatches(rule, span)) ?? false;
}
