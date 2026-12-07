/**
 * The feedback widget, loaded lazily (`feedback-loader.ts`) so a page that never shows it pays
 * nothing: a launcher pill and the feedback form, each one host element holding a shadow root
 * (closed), built with DOM calls only, so a strict Content Security Policy or Trusted Types do not
 * stop it. The card follows Probara Vis's floating card: the system font (a shadow root cannot use
 * `@font-face`), the Möbius mark, and its actions on one line. Its colours follow the page's
 * `color-scheme`: dark on a dark page.
 */
import { drawMark } from './feedback-mark.js';
import { feedbackStrings, type FeedbackLocale, type FeedbackStrings } from './feedback-i18n.js';

/** The attribute of the widget's host elements. */
export const FEEDBACK_ATTRIBUTE = 'data-probara-feedback';

export type FeedbackPosition = 'bottom-right' | 'bottom-left';

/** An image the visitor captured or picked in the form. */
export interface FeedbackScreenshot {
  filename: string;
  contentType: string;
  data: Uint8Array;
}

export interface FeedbackValues {
  message: string;
  name: string;
  email: string;
  screenshot?: FeedbackScreenshot;
}

export interface FeedbackUi {
  remove(): void;
}

export interface FormOptions {
  kind: 'feedback' | 'crash';
  locale?: FeedbackLocale;
  position: FeedbackPosition;
  /**
   * Offers a screenshot: the visible page when the browser can capture it, an image the visitor
   * picks otherwise; one over `maxBytes` is sent as a JPEG, or left out when still too large.
   */
  screenshot?: { maxBytes: number };
  /** Sends what the visitor typed; returns the feedback id, empty when nothing was sent. */
  onSubmit(values: FeedbackValues): string;
  onClose(): void;
}

const CSS = `
:host { all: initial; color-scheme: inherit;
  --pf-card: #fdfcfe; --pf-fg: #1f1e25; --pf-muted: #646071; --pf-border: #e4e3ea; --pf-input: #e4e3ea;
  --pf-hover: #1f1e250f; --pf-primary: #724fbc; --pf-primary-fg: #fdfcfe; --pf-destructive: #bd413f;
  --pf-ok: #448052; --pf-shadow-near: #0c0b0f1f; --pf-shadow-far: #0c0b0f59; }
@supports (color: light-dark(#000, #fff)) {
  :host {
    --pf-card: light-dark(#fdfcfe, #16151a);
    --pf-fg: light-dark(#1f1e25, #f0eff4);
    --pf-muted: light-dark(#646071, #a4a0b1);
    --pf-border: light-dark(#e4e3ea, #fdfcfe1a);
    --pf-input: light-dark(#e4e3ea, #fdfcfe26);
    --pf-hover: light-dark(#1f1e250f, #f0eff414);
    --pf-primary: light-dark(#724fbc, #a890e8);
    --pf-primary-fg: light-dark(#fdfcfe, #16151a);
    --pf-destructive: light-dark(#bd413f, #d96f6f);
    --pf-ok: light-dark(#448052, #7fb482);
    --pf-shadow-near: light-dark(#0c0b0f1f, #06050880);
    --pf-shadow-far: light-dark(#0c0b0f59, #060508b3);
  }
}
.card { position: relative; box-sizing: border-box; width: min(360px, calc(100vw - 32px));
  padding: 12px 16px 16px; border: 1px solid var(--pf-border); border-radius: 16px;
  background: var(--pf-card); color: var(--pf-fg);
  box-shadow: 0 2px 6px var(--pf-shadow-near), 0 30px 70px -20px var(--pf-shadow-far);
  font: 13px/1.45 system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif;
  -webkit-font-smoothing: antialiased; }
.top { display: flex; align-items: center; min-height: 28px; margin: 0 0 8px; padding-right: 28px;
  gap: 7px; color: var(--pf-muted); font-size: 11.5px; font-weight: 600; line-height: 1; }
.mark { display: block; flex: none; width: 22px; height: 12px; }
form, .done { display: flex; flex-direction: column; gap: 14px; margin: 0; }
.heading { margin: 0; font-size: 17px; font-weight: 600; line-height: 1.3; letter-spacing: -0.012em; }
.lead { margin: -8px 0 0; color: var(--pf-muted); }
.field { display: flex; flex-direction: column; gap: 6px; }
label { font-weight: 500; font-size: 12.5px; }
input, textarea { box-sizing: border-box; width: 100%; padding: 7px 10px; border: 1px solid var(--pf-input);
  border-radius: 8px; background: transparent; color: inherit; font: inherit; }
textarea { min-height: 88px; resize: vertical; }
textarea[aria-invalid='true'] { border-color: var(--pf-destructive); }
button { box-sizing: border-box; display: inline-flex; align-items: center; justify-content: center;
  gap: 6px; height: 32px; padding: 0 10px; border: 1px solid transparent; border-radius: 6px;
  background: transparent; color: inherit; font: 500 13px/1 system-ui, -apple-system, 'Segoe UI',
  Roboto, sans-serif; white-space: nowrap; cursor: pointer; }
button:focus-visible, input:focus-visible, textarea:focus-visible { outline: 2px solid var(--pf-primary);
  outline-offset: 2px; }
.primary { background: var(--pf-primary); color: var(--pf-primary-fg); }
.primary:hover { filter: brightness(1.08); }
.outline { border-color: var(--pf-border); background: var(--pf-card); }
.outline:hover, .close:hover { background: var(--pf-hover); }
.actions { display: flex; flex-wrap: nowrap; align-items: center; justify-content: flex-end; gap: 8px; }
.close { position: absolute; top: 12px; right: 10px; width: 28px; height: 28px; padding: 0;
  color: var(--pf-muted); }
.message { margin: 0; }
.message.ok { color: var(--pf-ok); font-weight: 500; }
.launcher { height: 38px; padding: 0 16px 0 13px; gap: 9px; border: 1px solid var(--pf-border);
  border-radius: 999px; background: var(--pf-card); color: var(--pf-fg);
  box-shadow: 0 2px 6px var(--pf-shadow-near), 0 30px 70px -20px var(--pf-shadow-far); }
.launcher .mark { width: 20px; height: 11px; }
.shot-row { display: flex; align-items: center; gap: 10px; }
img.shot { display: block; max-width: 96px; max-height: 56px; border: 1px solid var(--pf-border);
  border-radius: 6px; object-fit: cover; }
[hidden] { display: none !important; }
`;

const SVG = 'http://www.w3.org/2000/svg';

function hostElement(
  doc: Document,
  position: FeedbackPosition,
  zIndex: string,
): {
  host: HTMLElement;
  root: ShadowRoot;
} {
  const host = doc.createElement('div');
  host.setAttribute(FEEDBACK_ATTRIBUTE, '');
  for (const [name, value] of [
    ['position', 'fixed'],
    [position === 'bottom-left' ? 'left' : 'right', '16px'],
    ['bottom', '16px'],
    ['z-index', zIndex],
  ] as const) {
    host.style.setProperty(name, value, 'important');
  }
  const root = host.attachShadow({ mode: 'closed' });
  const view = doc.defaultView;
  if (view !== null && 'adoptedStyleSheets' in root) {
    const sheet = new view.CSSStyleSheet();
    sheet.replaceSync(CSS);
    root.adoptedStyleSheets = [sheet];
  } else {
    const style = doc.createElement('style');
    style.textContent = CSS;
    root.append(style);
  }
  ((doc.body as HTMLElement | null) ?? doc.documentElement).append(host);
  return { host, root };
}

function element<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const out = doc.createElement(tag);
  if (className !== undefined) out.className = className;
  if (text !== undefined) out.textContent = text;
  return out;
}

function closeIcon(doc: Document): SVGSVGElement {
  const svg = doc.createElementNS(SVG, 'svg');
  for (const [name, value] of [
    ['viewBox', '0 0 24 24'],
    ['width', '16'],
    ['height', '16'],
    ['fill', 'none'],
    ['stroke', 'currentColor'],
    ['stroke-width', '2'],
    ['stroke-linecap', 'round'],
    ['aria-hidden', 'true'],
  ] as const) {
    svg.setAttribute(name, value);
  }
  const path = doc.createElementNS(SVG, 'path');
  path.setAttribute('d', 'M18 6 6 18M6 6l12 12');
  svg.append(path);
  return svg;
}

/** The launcher pill: the mark and "Send feedback"; `onOpen` on click. */
export function mountLauncher(
  doc: Document,
  options: { locale?: FeedbackLocale; position: FeedbackPosition; onOpen(): void },
): FeedbackUi {
  const strings = feedbackStrings(options.locale);
  const { host, root } = hostElement(doc, options.position, '2147483646');
  const button = element(doc, 'button', 'launcher');
  button.type = 'button';
  button.append(drawMark(doc, 'currentColor'), strings.sendFeedback);
  button.addEventListener('click', () => {
    options.onOpen();
  });
  root.append(button);
  return {
    remove() {
      host.remove();
    },
  };
}

function textField(
  doc: Document,
  id: string,
  label: string,
  control: HTMLInputElement | HTMLTextAreaElement,
): HTMLDivElement {
  const field = element(doc, 'div', 'field');
  const caption = element(doc, 'label', undefined, label);
  caption.htmlFor = id;
  control.id = id;
  field.append(caption, control);
  return field;
}

type DisplayMedia = (options: object) => Promise<MediaStream>;

function displayMedia(doc: Document): DisplayMedia | undefined {
  const devices: Partial<MediaDevices> | undefined = doc.defaultView?.navigator.mediaDevices;
  if (typeof devices?.getDisplayMedia !== 'function') return undefined;
  return (options) =>
    devices.getDisplayMedia?.(options) ?? Promise.reject(new Error('no display capture'));
}

function nextFrame(doc: Document): Promise<void> {
  return new Promise((resolve) => {
    const view = doc.defaultView;
    if (view === null) resolve();
    else
      view.requestAnimationFrame(() => {
        view.requestAnimationFrame(() => {
          resolve();
        });
      });
  });
}

function canvasBlob(
  canvas: HTMLCanvasElement,
  type: string,
  quality?: number,
): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob(resolve, type, quality);
  });
}

/** One frame of the tab the visitor shares, with the widget hidden; `null` when refused. */
async function capturePage(
  doc: Document,
  host: HTMLElement,
  capture: DisplayMedia,
  maxBytes: number,
): Promise<FeedbackScreenshot | null> {
  host.style.setProperty('visibility', 'hidden', 'important');
  let stream: MediaStream | undefined;
  try {
    await nextFrame(doc);
    stream = await capture({
      video: { displaySurface: 'browser' },
      audio: false,
      preferCurrentTab: true,
      selfBrowserSurface: 'include',
    });
    const video = doc.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;
    await video.play();
    while (video.videoWidth === 0) await nextFrame(doc);
    const canvas = doc.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext('2d')?.drawImage(video, 0, 0);
    const png = await canvasBlob(canvas, 'image/png');
    if (png !== null && png.size <= maxBytes) return await screenshotOf(png, 'screenshot.png');
    const jpeg = await canvasBlob(canvas, 'image/jpeg', 0.8);
    return jpeg !== null && jpeg.size <= maxBytes
      ? await screenshotOf(jpeg, 'screenshot.jpg')
      : null;
  } catch {
    return null;
  } finally {
    for (const track of stream?.getTracks() ?? []) track.stop();
    host.style.removeProperty('visibility');
  }
}

async function screenshotOf(blob: Blob, filename: string): Promise<FeedbackScreenshot> {
  return { filename, contentType: blob.type, data: new Uint8Array(await blob.arrayBuffer()) };
}

/** The screenshot row: a button that adds the screenshot, or removes it, and its thumbnail. */
function screenshotPicker(
  doc: Document,
  host: HTMLElement,
  strings: FeedbackStrings,
  maxBytes: number,
): { row: HTMLDivElement; value(): FeedbackScreenshot | undefined; clear(): void } {
  const row = element(doc, 'div', 'shot-row');
  const toggle = element(doc, 'button', 'outline', strings.addScreenshot);
  toggle.type = 'button';
  const picker = element(doc, 'input');
  picker.type = 'file';
  picker.accept = 'image/*';
  picker.hidden = true;
  const preview = element(doc, 'img', 'shot');
  preview.alt = strings.screenshot;
  preview.hidden = true;
  row.append(toggle, picker);
  let current: FeedbackScreenshot | undefined;
  let previewUrl: string | undefined;
  const clear = (): void => {
    current = undefined;
    if (previewUrl !== undefined) URL.revokeObjectURL(previewUrl);
    previewUrl = undefined;
    preview.remove();
    preview.removeAttribute('src');
    picker.value = '';
    toggle.textContent = strings.addScreenshot;
  };
  const show = (screenshot: FeedbackScreenshot): void => {
    clear();
    current = screenshot;
    previewUrl = URL.createObjectURL(
      new Blob([screenshot.data.slice()], { type: screenshot.contentType }),
    );
    preview.src = previewUrl;
    preview.hidden = false;
    row.append(preview);
    toggle.textContent = strings.removeScreenshot;
  };
  toggle.addEventListener('click', () => {
    if (current !== undefined) {
      clear();
      return;
    }
    const capture = displayMedia(doc);
    if (capture === undefined) {
      picker.click();
      return;
    }
    void capturePage(doc, host, capture, maxBytes).then((screenshot) => {
      if (screenshot !== null) show(screenshot);
    });
  });
  picker.addEventListener('change', () => {
    const picked = picker.files?.[0];
    if (picked === undefined || picked.size > maxBytes || !picked.type.startsWith('image/')) {
      picker.value = '';
      return;
    }
    void picked.arrayBuffer().then((buffer) => {
      show({ filename: picked.name, contentType: picked.type, data: new Uint8Array(buffer) });
    });
  });
  return { row, value: () => current, clear };
}

/** The feedback form, or the crash-report dialog: name, email and message, then Cancel and Send. */
export function openForm(doc: Document, options: FormOptions): FeedbackUi {
  const strings: FeedbackStrings = feedbackStrings(options.locale);
  const { host, root } = hostElement(doc, options.position, '2147483647');
  const card = element(doc, 'section', 'card');
  card.setAttribute('role', 'dialog');
  const crash = options.kind === 'crash';
  const title = crash ? strings.crashTitle : strings.sendFeedback;
  card.setAttribute('aria-label', title);
  const top = element(doc, 'div', 'top');
  top.append(drawMark(doc, 'brand'), strings.brand);
  const close = element(doc, 'button', 'close');
  close.type = 'button';
  close.setAttribute('aria-label', strings.close);
  close.append(closeIcon(doc));

  const form = element(doc, 'form');
  form.noValidate = true;
  const name = element(doc, 'input');
  name.name = 'name';
  name.autocomplete = 'name';
  name.maxLength = 128;
  const email = element(doc, 'input');
  email.name = 'email';
  email.type = 'email';
  email.autocomplete = 'email';
  email.maxLength = 254;
  const message = element(doc, 'textarea');
  message.name = 'message';
  message.maxLength = 4096;
  message.required = true;
  const cancel = element(doc, 'button', 'outline', strings.cancel);
  cancel.type = 'button';
  const send = element(doc, 'button', 'primary', strings.send);
  send.type = 'submit';
  const actions = element(doc, 'div', 'actions');
  actions.append(cancel, send);
  const shot =
    options.screenshot === undefined
      ? undefined
      : screenshotPicker(doc, host, strings, options.screenshot.maxBytes);
  form.append(element(doc, 'h2', 'heading', title));
  if (crash) form.append(element(doc, 'p', 'lead', strings.crashBody));
  form.append(
    textField(doc, 'probara-feedback-name', strings.name, name),
    textField(doc, 'probara-feedback-email', strings.email, email),
    textField(
      doc,
      'probara-feedback-message',
      crash ? strings.whatHappened : strings.message,
      message,
    ),
  );
  if (shot !== undefined) form.append(shot.row);
  form.append(actions);

  const done = element(doc, 'div', 'done');
  done.hidden = true;
  const result = element(doc, 'p', 'message');
  const doneActions = element(doc, 'div', 'actions');
  const doneClose = element(doc, 'button', 'outline', strings.close);
  doneClose.type = 'button';
  doneActions.append(doneClose);
  done.append(result, doneActions);

  card.append(top, close, form, done);
  root.append(card);

  let removed = false;
  const remove = (): void => {
    if (removed) return;
    removed = true;
    shot?.clear();
    host.remove();
    options.onClose();
  };
  for (const target of [close, cancel, doneClose]) target.addEventListener('click', remove);
  card.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') remove();
  });
  message.addEventListener('input', () => {
    message.removeAttribute('aria-invalid');
  });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (message.value.trim() === '') {
      message.setAttribute('aria-invalid', 'true');
      message.focus();
      return;
    }
    let id: string;
    try {
      const screenshot = shot?.value();
      id = options.onSubmit({
        message: message.value,
        name: name.value,
        email: email.value,
        ...(screenshot === undefined ? {} : { screenshot }),
      });
    } catch {
      id = '';
    }
    if (id === '') {
      result.className = 'message';
      result.textContent = strings.failed;
    } else {
      result.className = 'message ok';
      result.textContent = strings.done;
      form.hidden = true;
      done.hidden = false;
      doneClose.focus();
      return;
    }
    form.prepend(result);
  });
  message.focus();
  return { remove };
}
