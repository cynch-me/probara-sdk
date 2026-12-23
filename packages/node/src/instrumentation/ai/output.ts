import { MAX_CONTENT_LENGTH } from './content.js';
import { textPart, type Part } from './messages.js';

interface ToolCall {
  id?: unknown;
  name?: unknown;
  text: string;
}

export class StreamedOutput {
  readonly #texts = new Map<unknown, string>();
  readonly #tools = new Map<unknown, ToolCall>();
  #length = 0;

  constructor(readonly isRecorded: boolean) {}

  text(choice: unknown, added: unknown): void {
    const text = this.#take(added);
    if (text !== '') this.#texts.set(choice, (this.#texts.get(choice) ?? '') + text);
  }

  tool(index: unknown, call: { id?: unknown; name?: unknown }, added: unknown): void {
    if (!this.isRecorded) return;
    const known = this.#tools.get(index) ?? { text: '' };
    this.#tools.set(index, {
      id: known.id ?? call.id,
      name: known.name ?? call.name,
      text: known.text + this.#take(added),
    });
  }

  parts(): Part[][] {
    const tools = [...this.#tools.values()].map(({ id, name, text }): Part => ({
      type: 'tool_call',
      id,
      name,
      arguments: text,
    }));
    const texts = [...this.#texts.values()].map((text) => [textPart(text)]);
    const [first = [], ...others] = texts;
    return [[...first, ...tools], ...others];
  }

  #take(added: unknown): string {
    if (!this.isRecorded || typeof added !== 'string') return '';
    const taken = added.slice(0, Math.max(0, MAX_CONTENT_LENGTH - this.#length));
    this.#length += taken.length;
    return taken;
  }
}
