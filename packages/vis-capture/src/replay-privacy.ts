import { EventType, IncrementalSource, NodeType } from '@rrweb/types';
import { redactString } from './redact.js';

const NODE: { readonly Element: number } = NodeType;
const EVENT: Readonly<Record<'Meta' | 'FullSnapshot' | 'IncrementalSnapshot', number>> = EventType;
const SOURCE: Readonly<Record<'Mutation' | 'Input' | 'Scroll' | 'MediaInteraction', number>> =
  IncrementalSource;

export interface ReplayPrivacyOptions {
  maskAllText: boolean;
  maskAllInputs: boolean;
  blockAllMedia: boolean;
  mask?: readonly string[];
  unmask?: readonly string[];
  block?: readonly string[];
  unblock?: readonly string[];
  ignore?: readonly string[];
  maskAttributes?: readonly string[];
  maskFn?: (text: string) => string;
  alsoBlocked?: () => string;
}

export interface ReplayNodes {
  nodeOf(id: number): Node | null;
  idOf(node: Node): number;
}

export interface DescribedElement {
  id: number;
  tagName: string;
  textContent: string;
  attributes: Record<string, string>;
}

interface RecordedEvent {
  type: number;
  timestamp: number;
  data?: unknown;
}

export interface ReplayPrivacy {
  event(event: RecordedEvent): RecordedEvent | null;
  describe(element: Element): DescribedElement | null;
  hides(element: Element): boolean;
}

const MEDIA = [
  'img',
  'image',
  'svg',
  'video',
  'object',
  'picture',
  'embed',
  'map',
  'audio',
  'link[rel="icon"]',
  'link[rel="apple-touch-icon"]',
];
const DEFAULT_MASKED_ATTRIBUTES = ['title', 'placeholder', 'aria-label'];
const MAX_DESCRIBED_TEXT = 1000;
const CODE_TAGS = new Set(['style', 'script', 'noscript']);
const BUTTON_TYPES = new Set(['submit', 'button', 'reset']);
const VALUE_TAGS = new Set(['input', 'textarea', 'select']);
const DESCRIBED_ATTRIBUTES: Readonly<Record<string, string>> = {
  id: 'id',
  class: 'class',
  role: 'role',
  name: 'name',
  alt: 'alt',
  title: 'title',
  'aria-label': 'aria-label',
  'data-test-id': 'testId',
  'data-testid': 'testId',
  'data-sentry-component': 'data-sentry-component',
};

interface SerializedNode {
  type: number;
  id: number;
  tagName?: string;
  attributes?: Record<string, unknown>;
  textContent?: string;
  isStyle?: boolean;
  isSVG?: boolean;
  rootId?: number;
  needBlock?: boolean;
  childNodes?: SerializedNode[];
}

interface MutationData {
  source: number;
  adds: { parentId: number; nextId: number | null; node: SerializedNode }[];
  removes: { parentId: number }[];
  texts: { id: number; value: string | null }[];
  attributes: { id: number; attributes: Record<string, unknown> }[];
}

interface Sight {
  text: boolean;
  attributes: boolean;
  inputs: boolean;
}

const stars = (text: string): string => text.replace(/\S/g, '*');

function selectorOf(selectors: readonly string[] | undefined): string {
  const list = (selectors ?? []).filter((selector) => selector.trim() !== '');
  for (const selector of list) {
    try {
      document.createDocumentFragment().querySelector(selector);
    } catch {
      throw new TypeError(`not a valid CSS selector: ${selector}`);
    }
  }
  return list.join(', ');
}

const isElement = (node: Node | null): node is Element => node?.nodeType === 1;

function parentOf(node: Node): Element | null {
  const parent = node.parentNode;
  if (isElement(parent)) return parent;
  const root = parent ?? node;
  if ('host' in root) return root.host as Element;
  return (root as Partial<Document>).defaultView?.frameElement ?? null;
}

export function createReplayPrivacy(
  options: ReplayPrivacyOptions,
  nodes: ReplayNodes,
): ReplayPrivacy {
  const mask = selectorOf(options.mask);
  const unmask = selectorOf(options.unmask);
  const block = selectorOf([...(options.blockAllMedia ? MEDIA : []), ...(options.block ?? [])]);
  const unblock = selectorOf(options.unblock);
  const ignore = selectorOf(options.ignore);
  const maskedAttributes = new Set(options.maskAttributes ?? DEFAULT_MASKED_ATTRIBUTES);
  const maskText = options.maskFn ?? stars;
  const everPassword = new WeakSet<Element>();
  const matches = (element: Element, selector: string): boolean =>
    selector !== '' && element.matches(selector);

  function isBlocked(element: Element): boolean {
    return matches(element, block) && !matches(element, unblock);
  }

  const isHidden = (element: Element): boolean =>
    isBlocked(element) || matches(element, options.alsoBlocked?.() ?? '');

  function choiceOf(element: Element): boolean | undefined {
    if (matches(element, mask)) return true;
    return matches(element, unmask) ? false : undefined;
  }

  function sightIn(element: Element, outer: Sight): Sight {
    const masked = choiceOf(element);
    return masked === undefined ? outer : { text: masked, attributes: masked, inputs: masked };
  }

  function sightOf(node: Node): Sight {
    for (let at = isElement(node) ? node : parentOf(node); at !== null; at = parentOf(at)) {
      const masked = choiceOf(at);
      if (masked !== undefined) return { text: masked, attributes: masked, inputs: masked };
    }
    return { text: options.maskAllText, attributes: true, inputs: options.maskAllInputs };
  }

  function insideBlocked(node: Node, blocks = isBlocked): boolean {
    for (let at = isElement(node) ? node : parentOf(node); at !== null; at = parentOf(at)) {
      if (blocks(at)) return true;
    }
    return false;
  }

  function isPassword(element: Element): boolean {
    if (element.getAttribute('type')?.toLowerCase() === 'password') everPassword.add(element);
    return everPassword.has(element) || element.hasAttribute('data-rr-is-password');
  }

  function valueOf(element: Element, recorded: string, sight: Sight): string {
    if (isPassword(element)) return stars(recorded);
    const { value } = element as HTMLInputElement;
    if (!sight.inputs) return value;
    return options.maskFn === undefined ? stars(recorded) : options.maskFn(value);
  }

  function attributesOf(
    element: Element,
    recorded: Record<string, unknown>,
    sight: Sight,
  ): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    const tag = element.localName;
    const kind = element.getAttribute('type')?.toLowerCase() ?? '';
    for (const [name, value] of Object.entries(recorded)) {
      if (typeof value !== 'string') out[name] = value;
      else if (name === 'value' && VALUE_TAGS.has(tag)) {
        if (BUTTON_TYPES.has(kind)) out[name] = sight.text ? maskText(value) : value;
        else if (kind === 'checkbox' || kind === 'radio') out[name] = value;
        else out[name] = valueOf(element, value, sight);
      } else if (maskedAttributes.has(name)) out[name] = sight.attributes ? maskText(value) : value;
      else out[name] = value;
    }
    return out;
  }

  function textOf(parent: Element | null, recorded: string, sight: Sight): string {
    const tag = parent?.localName ?? '';
    if (CODE_TAGS.has(tag)) return recorded;
    if (tag === 'textarea' && parent !== null) return valueOf(parent, recorded, sight);
    return sight.text ? maskText(recorded) : recorded;
  }

  function placeholder(node: SerializedNode, element: Element | null): SerializedNode {
    const box = element?.getBoundingClientRect();
    return {
      type: node.type,
      id: node.id,
      tagName: node.tagName ?? 'div',
      attributes: {
        rr_width: `${String(box?.width ?? 0)}px`,
        rr_height: `${String(box?.height ?? 0)}px`,
      },
      childNodes: [],
      needBlock: true,
      ...(node.isSVG === undefined ? {} : { isSVG: node.isSVG }),
      ...(node.rootId === undefined ? {} : { rootId: node.rootId }),
    };
  }

  function tree(node: SerializedNode, outer: Sight, parent: Element | null): SerializedNode {
    if (node.type === NODE.Element) {
      const element = nodes.nodeOf(node.id);
      if (!isElement(element)) return placeholder(node, null);
      if (node.needBlock === true) return node;
      if (isBlocked(element)) return placeholder(node, element);
      const sight = sightIn(element, outer);
      return {
        ...node,
        attributes: attributesOf(element, node.attributes ?? {}, sight),
        childNodes: (node.childNodes ?? []).map((child) => tree(child, sight, element)),
      };
    }
    if (node.textContent !== undefined) {
      return node.isStyle === true
        ? node
        : { ...node, textContent: textOf(parent, node.textContent, outer) };
    }
    return node.childNodes === undefined
      ? node
      : { ...node, childNodes: node.childNodes.map((child) => tree(child, outer, parent)) };
  }

  function mutation(data: MutationData): MutationData | null {
    const adds = data.adds.flatMap((add) => {
      const parent = nodes.nodeOf(add.parentId);
      if (parent === null || insideBlocked(parent)) return [];
      return [{ ...add, node: tree(add.node, sightOf(parent), isElement(parent) ? parent : null) }];
    });
    const texts = data.texts.flatMap((text) => {
      const node = nodes.nodeOf(text.id);
      if (node === null || insideBlocked(node)) return [];
      return [
        {
          ...text,
          value: text.value === null ? null : textOf(node.parentElement, text.value, sightOf(node)),
        },
      ];
    });
    const attributes = data.attributes.flatMap((change) => {
      const element = nodes.nodeOf(change.id);
      if (!isElement(element) || insideBlocked(element)) return [];
      return [
        { ...change, attributes: attributesOf(element, change.attributes, sightOf(element)) },
      ];
    });
    const removes = data.removes.filter(({ parentId }) => {
      const parent = nodes.nodeOf(parentId);
      return parent === null || !insideBlocked(parent);
    });
    if (adds.length + texts.length + attributes.length + removes.length === 0) return null;
    return { ...data, adds, removes, texts, attributes };
  }

  function input(data: { id: number; text?: string }): object | null {
    const element = nodes.nodeOf(data.id);
    if (!isElement(element) || insideBlocked(element) || matches(element, ignore)) return null;
    const kind = element.getAttribute('type')?.toLowerCase();
    if (typeof data.text !== 'string' || kind === 'checkbox' || kind === 'radio') return data;
    return { ...data, text: valueOf(element, data.text, sightOf(element)) };
  }

  function incremental(data: { source: number; id?: number }): object | null {
    switch (data.source) {
      case SOURCE.Mutation:
        return mutation(data as MutationData);
      case SOURCE.Input:
        return input(data as { id: number; text?: string });
      case SOURCE.Scroll:
      case SOURCE.MediaInteraction: {
        const node = nodes.nodeOf(data.id ?? -1);
        return node === null || insideBlocked(node) ? null : data;
      }
      default:
        return data;
    }
  }

  function shownText(element: Element): string {
    let text = '';
    const read = (node: Node, outer: Sight): void => {
      if (text.length >= MAX_DESCRIBED_TEXT) return;
      if (node.nodeType === 3) {
        text += textOf(node.parentElement, node.nodeValue ?? '', outer);
        return;
      }
      if (!isElement(node) || isHidden(node) || VALUE_TAGS.has(node.localName)) return;
      const sight = sightIn(node, outer);
      for (const child of node.childNodes) read(child, sight);
    };
    read(element, sightOf(element));
    return text.trim().replace(/\s+/g, ' ').slice(0, MAX_DESCRIBED_TEXT);
  }

  return {
    event(event) {
      if (event.type === EVENT.Meta) {
        const data = event.data as { href: string };
        return { ...event, data: { ...data, href: redactString(data.href) } };
      }
      if (event.type === EVENT.FullSnapshot) {
        const data = event.data as { node: SerializedNode };
        const sight = {
          text: options.maskAllText,
          attributes: true,
          inputs: options.maskAllInputs,
        };
        return { ...event, data: { ...data, node: tree(data.node, sight, null) } };
      }
      if (event.type !== EVENT.IncrementalSnapshot) return event;
      const data = incremental(event.data as { source: number });
      return data === null ? null : { ...event, data };
    },
    hides: (element) => insideBlocked(element, isHidden),
    describe(element) {
      const id = nodes.idOf(element);
      if (id < 0) return null;
      const sight = sightOf(element);
      const hidden = insideBlocked(element, isHidden);
      const attributes: Record<string, string> = {};
      for (const [name, key] of Object.entries(DESCRIBED_ATTRIBUTES)) {
        const value = element.getAttribute(name);
        if (value === null || value === '') continue;
        const masked = maskedAttributes.has(name) || name === 'alt';
        if (masked && hidden) continue;
        attributes[key] = redactString(masked && sight.attributes ? maskText(value) : value);
      }
      return {
        id,
        tagName: element.localName,
        textContent: hidden ? '' : redactString(shownText(element)),
        attributes,
      };
    },
  };
}
