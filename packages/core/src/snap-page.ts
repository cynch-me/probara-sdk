/**
 * The page side of `probaraSnap`: what holds the page under test still while it is captured, and gives it back as it
 * was. One function without a reference to anything outside it, because it runs in two ways: the Vitest and Cypress
 * reporters call it with the window of the page, and the Playwright reporter evaluates its source in the page.
 */
import type { SnapSettling, SnapSize, SnapStabilizeSteps } from './snap-options.js';

/** What a capture asks of the page. */
export interface SnapPageContext extends Omit<SnapSettling, 'timeout'> {
  /** The whole page is captured: fixed and sticky elements must not follow the scroll. */
  fullPage?: boolean | undefined;
  /** The page is captured at several sizes. */
  viewports?: boolean | undefined;
  /** CSS selectors of elements made invisible, keeping their space. */
  hide?: readonly string[] | undefined;
  /** CSS selectors of elements taken out of the layout. */
  remove?: readonly string[] | undefined;
}

/** What the page says of itself. */
export interface SnapPageFacts {
  viewport: SnapSize;
  /** The size of the whole page. */
  document: SnapSize;
  colorMode: 'light' | 'dark';
  mediaType: 'screen' | 'print';
  /** The `lang` of `<html>`, as a BCP 47 tag. */
  locale?: string;
  url: string;
  userAgent: string;
}

/** The element a tool renders into, such as the root of a story: what the page shows outside of it is content too, as a portal is. */
export interface SnapCanvas {
  /** The space around what is seen outside of the element, in CSS pixels. */
  padding: number | readonly number[];
  /** The selector of what the tool itself has in the page. */
  ignore: string;
}

export type SnapLook = 'itself' | 'content';

/** The page of one capture. Every change it makes is undone by `restore`. */
export interface SnapPage {
  /** Applies the styles, pauses what moves and starts loading what must be waited for. */
  hold(context: SnapPageContext): void;
  /** What the page still waits for, in words: nothing once it settled. */
  pending(): string[];
  /** Fixes sizes and positions, once the page settled. */
  fix(): void;
  /** Hides or removes elements, as the `hide` and `remove` of the context do by selector. */
  conceal(elements: readonly unknown[], how: 'hide' | 'remove'): void;
  /** Paints a box of `color` over elements, given as such or by their CSS selector. */
  cover(targets: readonly unknown[], color: string): void;
  /** An empty element over a part of the page: over `area`, or around an element, grown by its padding. */
  frame(
    target:
      | { area: { x: number; y: number } & SnapSize }
      | { element: unknown; padding: readonly number[]; canvas?: SnapCanvas | undefined },
  ): unknown;
  /**
   * How an element can be seen: as `itself`, when it has a size and is not hidden, or only by its `content`, which
   * `frame` surrounds. None when nothing of it is seen. Of a `canvas`, only its content counts.
   */
  look(element: unknown, canvas?: SnapCanvas): SnapLook | undefined;
  facts(): SnapPageFacts;
  restore(): void;
}

interface PageRect extends SnapSize {
  left: number;
  top: number;
}

interface PageStyle {
  getPropertyValue(name: string): string;
  getPropertyPriority(name: string): string;
  setProperty(name: string, value: string, priority?: string): void;
  removeProperty(name: string): void;
}

interface PageNode {
  readonly tagName: string;
  readonly style?: PageStyle;
  readonly classList: {
    add(name: string): void;
    remove(name: string): void;
    contains(name: string): boolean;
  };
  readonly scrollWidth: number;
  readonly scrollHeight: number;
  readonly offsetWidth?: number;
  readonly offsetHeight?: number;
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  getBoundingClientRect(): PageRect;
  getClientRects(): { readonly length: number };
  readonly nodeType: number;
  readonly textContent: string | null;
  readonly childNodes: Iterable<PageNode>;
  readonly children: Iterable<PageNode>;
  readonly shadowRoot?: PageNode | null;
  assignedNodes?(): readonly PageNode[];
  contains(node: PageNode): boolean;
  matches(selector: string): boolean;
  append(...nodes: PageNode[]): void;
  remove(): void;
  showPopover?(): void;
}

interface PageImage extends PageNode {
  readonly complete: boolean;
  readonly currentSrc: string;
  readonly loading: string;
  readonly naturalWidth: number;
  readonly naturalHeight: number;
  decoding: string;
  src: string;
  crossOrigin: string | null;
  addEventListener(event: 'load' | 'error', listener: () => void, options: { once: true }): void;
}

interface PageSvg extends PageNode {
  readonly ownerSVGElement: PageSvg | null;
  getCurrentTime(): number;
  setCurrentTime(seconds: number): void;
  animationsPaused(): boolean;
  pauseAnimations(): void;
  unpauseAnimations(): void;
}

interface PageCanvas extends PageNode {
  width: number;
  height: number;
  getContext(kind: '2d'): { drawImage(image: PageImage, x: number, y: number): void } | null;
  toDataURL(type: string): string;
}

interface PageSheet {
  replaceSync(css: string): void;
}

interface PageWindow {
  readonly innerWidth: number;
  readonly innerHeight: number;
  readonly scrollX: number;
  readonly scrollY: number;
  readonly location: { readonly href: string };
  readonly navigator: { readonly userAgent: string };
  readonly CSSStyleSheet: new () => PageSheet;
  readonly Image: new () => PageImage;
  readonly document: {
    readonly documentElement: PageNode & { readonly lang: string };
    readonly body: PageNode | null;
    readonly images: Iterable<PageImage>;
    readonly fonts?: { readonly status: string };
    adoptedStyleSheets: readonly PageSheet[];
    createElement(tag: string): PageNode;
    createRange(): {
      selectNodeContents(node: PageNode): void;
      getClientRects(): Iterable<PageRect>;
    };
    querySelector(selector: string): PageNode | null;
    querySelectorAll(selector: string): Iterable<PageNode>;
  };
  getComputedStyle(element: PageNode, pseudo?: string): PageStyle;
  matchMedia(query: string): { readonly matches: boolean };
}

/** The page of one capture, in the window `target`. */
export function createSnapPage(target: object): SnapPage {
  const view = target as PageWindow;
  const { document } = view;
  const root = document.documentElement;
  let undo: (() => void)[] = [];
  let waits: { explanation: string; settled: () => boolean }[] = [];
  let steps: SnapStabilizeSteps = {};
  let held: SnapPageContext = {};
  /** Counts the captures, so an image that loads after its capture changes nothing. */
  let capture = 0;

  function setAttribute(element: PageNode, name: string, value: string): void {
    const before = element.getAttribute(name);
    element.setAttribute(name, value);
    undo.push(() => {
      if (before === null) element.removeAttribute(name);
      else element.setAttribute(name, before);
    });
  }

  function setStyle(element: PageNode, name: string, value: string): () => void {
    const { style } = element;
    if (style === undefined) return () => undefined;
    const bare = element.getAttribute('style') === null;
    const before = style.getPropertyValue(name);
    const priority = style.getPropertyPriority(name);
    style.setProperty(name, value, 'important');
    return () => {
      if (before === '') style.removeProperty(name);
      else style.setProperty(name, before, priority);
      if (bare && element.getAttribute('style') === '') element.removeAttribute('style');
    };
  }

  function addStyles(css: string): void {
    const sheet = new view.CSSStyleSheet();
    sheet.replaceSync(css);
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    undo.push(() => {
      document.adoptedStyleSheets = document.adoptedStyleSheets.filter((each) => each !== sheet);
    });
  }

  function checkSelector(selector: string): void {
    try {
      document.querySelector(selector);
    } catch {
      throw new TypeError(`probaraSnap(): "${selector}" is no valid CSS selector`);
    }
  }

  function wants(step: keyof SnapStabilizeSteps): boolean {
    return held.stabilize !== false && steps[step] !== false;
  }

  function stylesOf(context: SnapPageContext): string {
    const rules = [
      '[data-probara-snap="transparent"] { opacity: 0 !important; color: transparent !important; font-family: monospace !important; }',
      '[data-probara-snap-no-radius]:not([data-probara-snap-no-radius="false"]) { border-radius: 0 !important; }',
      '[data-probara-snap-hide] { visibility: hidden !important; }',
      ...(context.hide ?? []).map((selector) => `${selector} { visibility: hidden !important; }`),
      '[data-probara-snap="removed"] { display: none !important; }',
      ...(context.remove ?? []).map((selector) => `${selector} { display: none !important; }`),
    ];
    if (context.animations !== 'allow') {
      rules.push(
        '*, *::before, *::after { animation-delay: 0s !important; animation-duration: 0s !important; transition-delay: 0s !important; transition-duration: 0s !important; scroll-behavior: auto !important; }',
      );
    }
    if (wants('hideCarets')) rules.push('* { caret-color: transparent !important; }');
    if (wants('hideScrollbars')) {
      rules.push(
        '* { scrollbar-width: none !important; }',
        '::-webkit-scrollbar { display: none !important; }',
      );
    }
    if (wants('fontAntialiasing')) {
      rules.push('* { -webkit-font-smoothing: antialiased !important; }');
    }
    return rules.join('\n');
  }

  function disableSpellcheck(): void {
    const fields = 'input, textarea, [contenteditable]:not([contenteditable="false"])';
    for (const field of document.querySelectorAll(fields))
      setAttribute(field, 'spellcheck', 'false');
  }

  function loadImages(): boolean {
    let loaded = true;
    for (const image of document.images) {
      if (image.decoding !== 'sync') setAttribute(image, 'decoding', 'sync');
      if (image.loading !== 'eager') setAttribute(image, 'loading', 'eager');
      if (!image.complete) loaded = false;
    }
    return loaded;
  }

  function loadLargestSrcset(): void {
    for (const element of document.querySelectorAll('img[srcset], source[srcset]')) {
      const candidates = [
        ...(element.getAttribute('srcset') ?? '').matchAll(
          /\s*(\S*[^\s,])(?:\s+(\d+(?:\.\d+)?)([wx]))?\s*(?:,|$)/g,
        ),
      ].map(([, url = '', size = '1', unit = 'x']) => ({ url, size: Number(size), unit }));
      const [first] = candidates;
      if (first === undefined || candidates.some(({ unit }) => unit !== first.unit)) continue;
      const { url, size, unit } = candidates.reduce((a, b) => (b.size > a.size ? b : a));
      setAttribute(element, 'srcset', `${url} ${size}${unit}`);
    }
  }

  function isGif(image: PageImage): boolean {
    const source = image.currentSrc || image.src;
    return (
      image.getAttribute('data-probara-snap-gif') !== null ||
      /^data:image\/gif[;,]/i.test(source) ||
      /\.gif(?:$|[?#])/i.test(source)
    );
  }

  function pauseGifs(): void {
    const taken = capture;
    const busy = new Set<PageImage>();
    for (const image of document.images) {
      if (!isGif(image)) continue;
      const copy = new view.Image();
      const done = () => {
        busy.delete(image);
      };
      busy.add(image);
      copy.crossOrigin = 'anonymous';
      copy.addEventListener('error', done, { once: true });
      copy.addEventListener(
        'load',
        () => {
          if (taken !== capture) return;
          const canvas = document.createElement('canvas') as PageCanvas;
          canvas.width = copy.naturalWidth;
          canvas.height = copy.naturalHeight;
          let frame: string;
          try {
            canvas.getContext('2d')?.drawImage(copy, 0, 0);
            frame = canvas.toDataURL('image/png');
          } catch {
            done();
            return;
          }
          const animated = (['src', 'srcset'] as const).flatMap((name) => {
            const value = image.getAttribute(name);
            return value === null ? [] : [{ name, value }];
          });
          image.addEventListener('load', done, { once: true });
          image.addEventListener(
            'error',
            () => {
              if (taken === capture) {
                for (const { name, value } of animated) image.setAttribute(name, value);
              }
              done();
            },
            { once: true },
          );
          for (const { name } of animated) setAttribute(image, name, frame);
        },
        { once: true },
      );
      copy.src = image.currentSrc || image.src;
    }
    waits.push({
      explanation: 'some GIFs are still being paused',
      settled: () => busy.size === 0,
    });
  }

  function pauseSvgAnimations(): void {
    const clocks = new Set<PageSvg>();
    const endless = '[repeatCount="indefinite"], [repeatDur="indefinite"]';
    for (const animation of document.querySelectorAll(endless)) {
      let svg = (animation as Partial<PageSvg>).ownerSVGElement ?? null;
      for (; svg !== null; svg = svg.ownerSVGElement) clocks.add(svg);
    }
    for (const svg of clocks) {
      const time = svg.getCurrentTime();
      const paused = svg.animationsPaused();
      svg.pauseAnimations();
      svg.setCurrentTime(0);
      undo.push(() => {
        svg.setCurrentTime(time);
        if (!paused) svg.unpauseAnimations();
      });
    }
  }

  function waitForBackgroundImages(): void {
    const option = steps.waitForBackgroundImages;
    const marked = '[data-probara-snap-background], [data-probara-snap-background] *';
    const selector = option === true ? '*' : typeof option === 'object' ? option.selector : marked;
    checkSelector(selector);
    const urls = new Set<string>();
    for (const element of document.querySelectorAll(selector)) {
      for (const pseudo of [undefined, '::before', '::after']) {
        const value = view.getComputedStyle(element, pseudo).getPropertyValue('background-image');
        for (const [, quoted, bare] of value.matchAll(/url\((?:"((?:[^"\\]|\\.)*)"|([^)]*))\)/g)) {
          const url = (quoted ?? bare ?? '').replace(/\\(.)/g, '$1');
          if (url !== '' && !url.startsWith('data:')) urls.add(url);
        }
      }
    }
    const images = [...urls].map((url) => {
      const image = new view.Image();
      image.decoding = 'sync';
      image.src = url;
      return image;
    });
    waits.push({
      explanation: 'some background images are still loading',
      settled: () => images.every((image) => image.complete),
    });
  }

  function isVisible(element: PageNode): boolean {
    return element.getClientRects().length > 0;
  }

  function roundImageSizes(): void {
    for (const image of document.images) {
      if (!image.complete || image.naturalWidth === 0) continue;
      const style = view.getComputedStyle(image);
      for (const side of ['width', 'height']) {
        const size = Number.parseFloat(style.getPropertyValue(side));
        if (Number.isFinite(size) && !Number.isInteger(size)) {
          undo.push(setStyle(image, side, `${Math.round(size)}px`));
        }
      }
    }
  }

  function holdSticky(): void {
    for (const element of document.querySelectorAll('*')) {
      if (element.tagName === 'IFRAME') continue;
      const position = view.getComputedStyle(element).getPropertyValue('position');
      if (position !== 'fixed' && position !== 'sticky') continue;
      const before = element.getBoundingClientRect();
      const back = setStyle(element, 'position', position === 'fixed' ? 'absolute' : 'relative');
      const after = element.getBoundingClientRect();
      const same = (['left', 'top', 'width', 'height'] as const).every(
        (side) => before[side] === after[side],
      );
      if (same) undo.push(back);
      else back();
    }
  }

  function restore(): void {
    capture += 1;
    waits = [];
    for (const step of undo.splice(0).reverse()) step();
    undo = [];
  }

  function hold(context: SnapPageContext): void {
    held = context;
    steps = typeof context.stabilize === 'object' ? context.stabilize : {};
    for (const selector of [...(context.hide ?? []), ...(context.remove ?? [])]) {
      checkSelector(selector);
    }
    if (!root.classList.contains('probara-snap')) {
      const bare = root.getAttribute('class') === null;
      root.classList.add('probara-snap');
      undo.push(() => {
        root.classList.remove('probara-snap');
        if (bare && root.getAttribute('class') === '') root.removeAttribute('class');
      });
    }
    addStyles(stylesOf(context));
    if (context.css !== undefined) addStyles(context.css);
    if (wants('disableSpellcheck')) disableSpellcheck();
    if (context.viewports === true && wants('loadLargestSrcset')) loadLargestSrcset();
    if (wants('waitForImages')) {
      loadImages();
      waits.push({ explanation: 'some images are still loading', settled: loadImages });
    }
    if (wants('waitForFonts')) {
      waits.push({
        explanation: 'some fonts are still loading',
        settled: () => document.fonts === undefined || document.fonts.status === 'loaded',
      });
    }
    if (wants('waitForBackgroundImages')) waitForBackgroundImages();
    if (wants('pauseGifs')) pauseGifs();
    if (wants('pauseSvgAnimations')) pauseSvgAnimations();
    if (wants('waitForAriaBusy')) {
      waits.push({
        explanation: 'some elements are still busy (aria-busy="true")',
        settled: () =>
          ![...document.querySelectorAll('[aria-busy="true"]')].some((each) => isVisible(each)),
      });
    }
  }

  /** The top layer of the page, so what it holds is above modal dialogs; it scrolls with the page. */
  function topLayer(): PageNode {
    const layer = document.createElement('div');
    layer.setAttribute('data-probara-snap-layer', '');
    layer.setAttribute('popover', 'manual');
    const style = {
      all: 'initial',
      display: 'block',
      position: 'absolute',
      left: '0',
      top: '0',
      width: '0',
      height: '0',
      margin: '0',
      padding: '0',
      border: 'none',
      overflow: 'visible',
      'pointer-events': 'none',
      'z-index': '2147483647',
    };
    for (const [name, value] of Object.entries(style)) setStyle(layer, name, value);
    root.append(layer);
    layer.showPopover?.();
    undo.push(() => {
      layer.remove();
    });
    return layer;
  }

  function boxAt(area: { x: number; y: number } & SnapSize, color: string): PageNode {
    const box = document.createElement('div');
    const style = {
      all: 'initial',
      display: 'block',
      position: 'absolute',
      left: `${area.x}px`,
      top: `${area.y}px`,
      width: `${area.width}px`,
      height: `${area.height}px`,
      background: color,
    };
    for (const [name, value] of Object.entries(style)) setStyle(box, name, value);
    return box;
  }

  /** Where an element is in the page, whatever the scroll. */
  function areaOf(element: PageNode): { x: number; y: number } & SnapSize {
    const { left, top, width, height } = element.getBoundingClientRect();
    return { x: left + view.scrollX, y: top + view.scrollY, width, height };
  }

  type Area = { x: number; y: number } & SnapSize;

  function meetOf(one: Area, other: Area): Area {
    const x = Math.max(one.x, other.x);
    const y = Math.max(one.y, other.y);
    return {
      x,
      y,
      width: Math.min(one.x + one.width, other.x + other.width) - x,
      height: Math.min(one.y + one.height, other.y + other.height) - y,
    };
  }

  function around(areas: readonly Area[]): Area {
    const x = Math.min(...areas.map((each) => each.x));
    const y = Math.min(...areas.map((each) => each.y));
    return {
      x,
      y,
      width: Math.max(...areas.map((each) => each.x + each.width)) - x,
      height: Math.max(...areas.map((each) => each.y + each.height)) - y,
    };
  }

  function grown(
    area: Area,
    [top = 0, right = top, bottom = top, left = right]: readonly number[],
  ): Area {
    return {
      x: area.x - left,
      y: area.y - top,
      width: area.width + left + right,
      height: area.height + top + bottom,
    };
  }

  function isDecorated(style: PageStyle): boolean {
    const says = (name: string) => style.getPropertyValue(name);
    const isSet = (name: string) => !['', 'none', 'auto'].includes(says(name));
    const color = says('background-color');
    return (
      !(color === '' || color === 'transparent' || /[,/]\s*0\)$/.test(color)) ||
      isSet('background-image') ||
      isSet('box-shadow') ||
      (isSet('outline-style') && parseFloat(says('outline-width')) > 0) ||
      ['top', 'right', 'bottom', 'left'].some(
        (side) => parseFloat(says(`border-${side}-width`)) > 0,
      )
    );
  }

  /** Whether a box has something to see of its own, which a mere container has not. */
  function draws(node: PageNode, style: PageStyle): boolean {
    const drawn =
      /^(?:img|canvas|video|audio|iframe|object|embed|input|textarea|select|button|progress|meter|hr|image|use|path|line|rect|circle|ellipse|polygon|polyline)$/i;
    return (
      drawn.test(node.tagName) ||
      isDecorated(style) ||
      ['::before', '::after'].some((pseudo) => {
        const own = view.getComputedStyle(node, pseudo);
        const content = own.getPropertyValue('content');
        return !['', 'none', 'normal'].includes(content) && (content !== '""' || isDecorated(own));
      })
    );
  }

  function areaOfRect({ left, top, width, height }: PageRect): Area {
    return { x: left + view.scrollX, y: top + view.scrollY, width, height };
  }

  /** Half of the line around a shape, which its box leaves out. */
  function strokeOf(node: PageNode, style: PageStyle): number {
    const isShape = /^(?:path|line|polyline|polygon|rect|circle|ellipse)$/i.test(node.tagName);
    if (!isShape || ['', 'none'].includes(style.getPropertyValue('stroke'))) return 0;
    return (parseFloat(style.getPropertyValue('stroke-width')) || 0) / 2;
  }

  /** The boxes with something to see in a node and under it, each as far as its containers show it. */
  function seenIn(node: PageNode, ignore?: string, own = true): Area[] {
    const seen: Area[] = [];
    const page: Area = { x: 0, y: 0, ...documentSize() };
    const add = (area: Area, clip: Area) => {
      const shown = meetOf(area, clip);
      if (shown.width > 0 && shown.height > 0 && (shown.width > 1 || shown.height > 1)) {
        seen.push(shown);
      }
    };
    /** `clip` bounds what is in the flow, and `outer` what an absolute element is placed in. */
    const visit = (each: PageNode, clip: Area, outer: Area, parent?: PageStyle) => {
      if (each.nodeType === 3) {
        if (parent?.getPropertyValue('visibility') !== 'visible' || !each.textContent?.trim())
          return;
        const range = document.createRange();
        range.selectNodeContents(each);
        for (const rect of range.getClientRects()) add(areaOfRect(rect), clip);
        return;
      }
      if (each.nodeType !== 1) return;
      if (each.matches(`[data-probara-snap-layer]${ignore === undefined ? '' : `, ${ignore}`}`))
        return;
      const style = view.getComputedStyle(each);
      const says = (name: string) => style.getPropertyValue(name);
      if (says('display') === 'none' || says('opacity') === '0') return;
      const position = says('position');
      const base = position === 'fixed' ? page : position === 'absolute' ? outer : clip;
      const area = areaOfRect(each.getBoundingClientRect());
      if ((own || each !== node) && says('visibility') === 'visible' && draws(each, style)) {
        add(grown(area, [strokeOf(each, style)]), base);
      }
      const cuts = says('display') !== 'contents' && says('overflow-x') !== 'visible';
      const inner = cuts ? meetOf(base, area) : base;
      const placed = position === 'static' && says('transform') === 'none' ? outer : inner;
      const under = each.shadowRoot?.childNodes ?? each.assignedNodes?.() ?? [];
      const nodes = [...under];
      for (const child of nodes.length > 0 ? nodes : each.childNodes)
        visit(child, inner, placed, style);
    };
    visit(node, page, page);
    return seen;
  }

  function hasOwnBox(node: PageNode): boolean {
    const { width, height } = node.getBoundingClientRect();
    const visibility = view.getComputedStyle(node).getPropertyValue('visibility');
    return width > 0 && height > 0 && visibility === 'visible';
  }

  /** The part of the page an element is seen in, and whether that is its own box. */
  function sightOf(
    node: PageNode,
    canvas?: SnapCanvas,
  ): { look: SnapLook; area: Area } | undefined {
    const own = areaOf(node);
    if (canvas === undefined) {
      if (hasOwnBox(node)) return { look: 'itself', area: own };
      const seen = seenIn(node);
      return seen.length === 0 ? undefined : { look: 'content', area: around(seen) };
    }
    const { padding, ignore } = canvas;
    const isInside = (area: Area) => {
      const { width, height } = meetOf(area, grown(own, [1]));
      return width >= area.width && height >= area.height;
    };
    const outside = [...(document.body?.children ?? [])].filter((each) => !each.contains(node));
    const inside = seenIn(node, ignore, false);
    const seen = [...inside, ...outside.flatMap((each) => seenIn(each, ignore))];
    if (seen.length === 0) return undefined;
    const far = seen.filter((area) => !isInside(area));
    if (far.length === 0) return { look: 'itself', area: own };
    const space = typeof padding === 'number' ? [padding] : padding;
    const near = seen.length > far.length ? [own] : [];
    return { look: 'content', area: around([...near, ...far.map((area) => grown(area, space))]) };
  }

  function documentSize(): SnapSize {
    const nodes = document.body === null ? [root] : [root, document.body];
    return {
      width: Math.max(...nodes.map((node) => Math.max(node.scrollWidth, node.offsetWidth ?? 0))),
      height: Math.max(...nodes.map((node) => Math.max(node.scrollHeight, node.offsetHeight ?? 0))),
    };
  }

  return {
    hold(context) {
      restore();
      try {
        hold(context);
      } catch (error) {
        restore();
        throw error;
      }
    },
    pending: () => waits.filter(({ settled }) => !settled()).map(({ explanation }) => explanation),
    fix() {
      if (wants('roundImageSize')) roundImageSizes();
      if (held.fullPage === true && wants('stabilizeSticky')) holdSticky();
    },
    conceal(elements, how) {
      const [name, value] = how === 'hide' ? ['visibility', 'hidden'] : ['display', 'none'];
      for (const element of elements) undo.push(setStyle(element as PageNode, name, value));
    },
    cover(targets, color) {
      const elements = targets.flatMap((each) => {
        if (typeof each !== 'string') return [each as PageNode];
        checkSelector(each);
        return [...document.querySelectorAll(each)];
      });
      if (elements.length === 0) return;
      const layer = topLayer();
      for (const element of elements) layer.append(boxAt(areaOf(element), color));
    },
    frame(wanted) {
      let area: { x: number; y: number } & SnapSize;
      if ('area' in wanted) ({ area } = wanted);
      else {
        const [top = 0, right = 0, bottom = 0, left = 0] = wanted.padding;
        const node = wanted.element as PageNode;
        const box = sightOf(node, wanted.canvas)?.area ?? areaOf(node);
        const page = documentSize();
        const x = Math.max(0, Math.floor(box.x - left));
        const y = Math.max(0, Math.floor(box.y - top));
        area = {
          x,
          y,
          width: Math.min(page.width, Math.ceil(box.x + box.width + right)) - x,
          height: Math.min(page.height, Math.ceil(box.y + box.height + bottom)) - y,
        };
      }
      if (area.width <= 0 || area.height <= 0) {
        throw new TypeError('probaraSnap(): the element is outside of the page');
      }
      const box = boxAt(area, 'transparent');
      topLayer().append(box);
      return box;
    },
    look: (element, canvas) => sightOf(element as PageNode, canvas)?.look,
    facts() {
      const scheme =
        document.body === null
          ? ''
          : view.getComputedStyle(document.body).getPropertyValue('color-scheme');
      const dark = /\bdark\b/.test(scheme) && !/\blight\b/.test(scheme);
      let locale: string | undefined;
      try {
        [locale] = Intl.getCanonicalLocales(root.lang.trim() || []);
      } catch {
        locale = undefined;
      }
      return {
        viewport: { width: view.innerWidth, height: view.innerHeight },
        document: documentSize(),
        colorMode:
          dark || view.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
        mediaType: view.matchMedia('print').matches ? 'print' : 'screen',
        ...(locale === undefined ? {} : { locale }),
        url: view.location.href,
        userAgent: view.navigator.userAgent,
      };
    },
    restore,
  };
}

/** The source of the page side, as an expression that answers its {@link SnapPage}: for a tool that drives the page from outside. */
export function snapPageScript(): string {
  return `(${createSnapPage.toString()})(window)`;
}

/** The part of the page side that settles it, near or across a protocol. */
export interface SettlingPage {
  hold(): unknown;
  pending(): readonly string[] | Promise<readonly string[]>;
  fix(): unknown;
  restore(): unknown;
}

const POLL_MS = 50;
/** Read once: a test may replace the clock and the timers of its page with fake ones. */
const { performance: clock, setTimeout: timer } = globalThis;
const now = clock.now.bind(clock);

/**
 * Holds the page still and waits until it settled, at most `timeoutMs`. A page that did not is given back as it was.
 *
 * @throws with everything that is still pending, when the page did not settle.
 */
export async function settleSnapPage(page: SettlingPage, timeoutMs: number): Promise<void> {
  try {
    await settle(page, timeoutMs);
  } catch (error) {
    await page.restore();
    throw error;
  }
}

/** Asks `look` until it answers something, at most `timeoutMs`: an element may show only a while after its page settled. */
export async function waitForSnapLook<T>(
  look: () => T | undefined | Promise<T | undefined>,
  timeoutMs: number,
): Promise<T | undefined> {
  const deadline = now() + timeoutMs;
  for (;;) {
    const found = await look();
    if (found !== undefined || now() >= deadline) return found;
    await new Promise<void>((resolve) => {
      timer(resolve, POLL_MS);
    });
  }
}

async function settle(page: SettlingPage, timeoutMs: number): Promise<void> {
  const deadline = now() + timeoutMs;
  await page.hold();
  for (;;) {
    const pending = await page.pending();
    if (pending.length === 0) break;
    if (now() >= deadline) {
      throw new Error(
        `probaraSnap(): the page did not settle in ${timeoutMs} ms:\n${pending.map((each) => `- ${each}`).join('\n')}`,
      );
    }
    await new Promise<void>((resolve) => {
      timer(resolve, POLL_MS);
    });
  }
  await page.fix();
}
