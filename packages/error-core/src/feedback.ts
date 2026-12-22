/**
 * User feedback, as Sentry's user feedback: a `feedback` envelope item whose message, contact and
 * links live in `contexts.feedback`. The user stays opaque (id and username); an email is sent only
 * as `contact_email`, when the visitor typed it.
 */
import type { TraceContext } from './propagation.js';
import type { Attachment, Platform, User } from './types.js';

export const MAX_FEEDBACK_MESSAGE_LENGTH = 4096;
export const MAX_FEEDBACK_NAME_LENGTH = 128;
export const MAX_FEEDBACK_EMAIL_LENGTH = 254;

/** Where the feedback came from: the widget, the crash-report dialog, or a `captureFeedback` call. */
export type FeedbackSource = 'widget' | 'api' | 'crash_report_dialog';

export interface FeedbackInput {
  message: string;
  name?: string;
  email?: string;
  /** The id of the error event the feedback answers. */
  associatedEventId?: string;
  /** The page the feedback was given on. */
  url?: string;
  tags?: Record<string, string>;
  /** `api` unless given. */
  source?: FeedbackSource;
  /** Uploads the replay of the session with the feedback, when one is held and allowed. */
  withReplay?: boolean;
  /** Files sent with the feedback, such as a screenshot; those over the size caps are left out. */
  attachments?: readonly Attachment[];
}

export interface FeedbackContext {
  message: string;
  name?: string;
  contact_email?: string;
  url?: string;
  associated_event_id?: string;
  replay_id?: string;
  source: FeedbackSource;
}

export interface FeedbackPayload {
  event_id: string;
  timestamp: number;
  platform: 'javascript' | 'node';
  release?: string;
  environment?: string;
  user?: Pick<User, 'id' | 'username'>;
  tags?: Record<string, string>;
  contexts: { feedback: FeedbackContext; trace?: TraceContext };
}

const EVENT_ID = /^[0-9a-f]{32}$/;

function trimmed(value: string | undefined): string | undefined {
  const text = value?.trim();
  return text === undefined || text === '' ? undefined : text;
}

/** The feedback context of `input`; `null` when its message is empty. */
export function feedbackContext(
  input: FeedbackInput,
  scrub: (text: string) => string,
): FeedbackContext | null {
  const message = trimmed(input.message);
  if (message === undefined) return null;
  const name = trimmed(input.name);
  const email = trimmed(input.email);
  const url = trimmed(input.url);
  const associated = input.associatedEventId;
  return {
    message: scrub(message).slice(0, MAX_FEEDBACK_MESSAGE_LENGTH),
    ...(name === undefined ? {} : { name: name.slice(0, MAX_FEEDBACK_NAME_LENGTH) }),
    ...(email === undefined || email.length > MAX_FEEDBACK_EMAIL_LENGTH
      ? {}
      : { contact_email: email }),
    ...(url === undefined ? {} : { url }),
    ...(associated !== undefined && EVENT_ID.test(associated)
      ? { associated_event_id: associated }
      : {}),
    source: input.source ?? 'api',
  };
}

export function feedbackPlatform(platform: Platform): FeedbackPayload['platform'] {
  return platform === 'node' ? 'node' : 'javascript';
}

export function opaqueUser(user: User | undefined): FeedbackPayload['user'] {
  if (user === undefined) return undefined;
  const out: Pick<User, 'id' | 'username'> = {};
  if (user.id !== undefined) out.id = user.id;
  if (user.username !== undefined) out.username = user.username;
  return Object.keys(out).length === 0 ? undefined : out;
}
