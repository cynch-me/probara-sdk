/**
 * The script-tag build's feedback widget: loaded from its published script of this very version,
 * only when the widget is shown.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FEEDBACK_SCRIPT_URL, loadFeedbackScript } from './feedback-script.js';
import { VERSION } from './version.js';

afterEach(() => {
  Reflect.deleteProperty(globalThis, 'ProbaraFeedback');
  vi.restoreAllMocks();
});

describe('the feedback script loader', () => {
  it('loads the widget script of this version from jsDelivr, once, and hands over its global', async () => {
    const appended: HTMLScriptElement[] = [];
    vi.spyOn(document.head, 'append').mockImplementation((...nodes) => {
      for (const node of nodes) if (node instanceof HTMLScriptElement) appended.push(node);
    });
    const widget = { openForm: () => ({ remove: () => undefined }) };
    const first = loadFeedbackScript();
    const second = loadFeedbackScript();
    expect(appended.map((script) => script.src)).toEqual([FEEDBACK_SCRIPT_URL]);
    expect(FEEDBACK_SCRIPT_URL).toBe(
      `https://cdn.jsdelivr.net/npm/@probara/browser@${VERSION}/dist/probara.feedback.min.js`,
    );
    Reflect.set(globalThis, 'ProbaraFeedback', widget);
    appended[0]?.dispatchEvent(new Event('load'));
    expect(await first).toBe(widget);
    expect(await second).toBe(widget);
  });
});
