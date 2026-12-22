import { methods, prototypeOf } from './data-libraries.js';
import type { LibraryFile } from './libraries.js';
import type { AnyFunction, Interceptable } from './load.js';

const SCRIPT = '\\.[cm]?js$';

function clientFile(
  library: string,
  integration: string,
  file: string,
  name: string,
  points: Readonly<Record<string, string>>,
): LibraryFile {
  return methods(
    { library, integration, file: new RegExp(`/${library}/${file}${SCRIPT}`), bindings: [name] },
    points,
  );
}

/** Changes the class behind a getter, which the library does not export, when it is first read. */
function onFirstRead(
  holder: Interceptable | undefined,
  name: string,
  change: (prototype: Interceptable) => void,
): void {
  if (holder === undefined) return;
  const property = Object.getOwnPropertyDescriptor(holder, name);
  const readable: { get?: (this: unknown) => unknown } = property ?? {};
  const { get: read } = readable;
  if (read === undefined) return;
  Object.defineProperty(holder, name, {
    ...property,
    get(this: unknown) {
      const made: unknown = Reflect.apply(read, this, []);
      if (typeof made === 'object' && made !== null) {
        change(Object.getPrototypeOf(made) as Interceptable);
      }
      return made;
    },
  });
}

const CHAT = 'resources/chat/completions(?:/completions)?';

const providers: LibraryFile[] = [
  clientFile('openai', 'OpenAI', CHAT, 'Completions', { create: 'openai.chat' }),
  clientFile('openai', 'OpenAI', 'resources/responses/responses', 'Responses', {
    create: 'openai.responses',
  }),
  clientFile('openai', 'OpenAI', 'resources/embeddings', 'Embeddings', {
    create: 'openai.embeddings',
  }),
  clientFile(
    '@anthropic-ai/sdk',
    'Anthropic',
    'resources/(?:beta/)?messages(?:/messages)?',
    'Messages',
    { create: 'anthropic.messages' },
  ),
  clientFile('openai', 'OpenAI', 'resources/conversations/conversations', 'Conversations', {
    create: 'openai.conversations',
  }),
  clientFile('openai', 'OpenAI', 'resources/decisions', 'Decisions', {
    create: 'openai.decisions',
  }),
  clientFile('@anthropic-ai/sdk', 'Anthropic', 'resources/completions', 'Completions', {
    create: 'anthropic.completions',
  }),
  clientFile('@anthropic-ai/sdk', 'Anthropic', 'lib/BetaMessageStream', 'BetaMessageStream', {
    _start: 'anthropic.stream',
  }),
  ...[
    ['BetaToolRunner', 'anthropic.runner'] as const,
    ['SessionToolRunner', 'anthropic.session'] as const,
  ].map(([name, point]): LibraryFile => ({
    library: '@anthropic-ai/sdk',
    integration: 'Anthropic',
    file: new RegExp(`/@anthropic-ai/sdk/lib/tools/${name}${SCRIPT}`),
    bindings: [name],
    change({ [name]: declared }, { intercept }) {
      intercept(prototypeOf(declared), Symbol.asyncIterator, point);
      return undefined;
    },
  })),
  {
    library: '@anthropic-ai/sdk',
    integration: 'Anthropic',
    file: /\/@anthropic-ai\/sdk\/lib\/tools\/BetaRunnableTool\.m?js$/,
    bindings: ['runRunnableTool'],
    change({ runRunnableTool: run }, { interceptable }) {
      return typeof run === 'function'
        ? { runRunnableTool: interceptable(run as AnyFunction, 'anthropic.tool') }
        : undefined;
    },
  },
  {
    library: '@google/genai',
    integration: 'GoogleGenAI',
    file: /\/@google\/genai\/dist\/(?:node\/)?index\.[cm]?js$/,
    bindings: ['Models', 'GoogleGenAI'],
    change({ Models, GoogleGenAI }, { intercept }) {
      const models = prototypeOf(Models);
      intercept(models, 'generateContentInternal', 'google.generate');
      intercept(models, 'generateContentStreamInternal', 'google.stream');
      intercept(models, 'embedContentInternal', 'google.embed');
      for (const name of ['interactions', 'decisions']) {
        onFirstRead(prototypeOf(GoogleGenAI), name, (api) => {
          intercept(api, 'create', `google.${name}`);
        });
      }
      return undefined;
    },
  },
  clientFile('@mistralai/mistralai', 'Mistral', '(?:esm/)?sdk/chat', 'Chat', {
    complete: 'mistral.chat',
    parse: 'mistral.chat',
    stream: 'mistral.stream',
    parseStream: 'mistral.stream',
  }),
  clientFile('@mistralai/mistralai', 'Mistral', '(?:esm/)?sdk/embeddings', 'Embeddings', {
    create: 'mistral.embeddings',
  }),
  clientFile('@mistralai/mistralai', 'Mistral', '(?:esm/)?sdk/agents', 'Agents', {
    complete: 'mistral.agent',
    stream: 'mistral.agent-stream',
  }),
  clientFile('@typesafe-ai/sdk', 'TypeSafe', 'dist/index', 'TypeSafeClient', {
    systemOne: 'typesafe.decide',
  }),
  clientFile('groq-sdk', 'Groq', CHAT, 'Completions', { create: 'groq.chat' }),
  clientFile('groq-sdk', 'Groq', 'resources/embeddings', 'Embeddings', {
    create: 'groq.embeddings',
  }),
  clientFile('together-ai', 'Together', CHAT, 'Completions', { create: 'together.chat' }),
  clientFile('together-ai', 'Together', 'resources/embeddings', 'Embeddings', {
    create: 'together.embeddings',
  }),
];

const VERCEL_CALLS = [
  'generateText',
  'streamText',
  'generateObject',
  'streamObject',
  'embed',
  'embedMany',
  'rerank',
];

const vercelAi: LibraryFile = {
  library: 'ai',
  integration: 'VercelAI',
  file: /\/ai\/dist\/index\.m?js$/,
  bindings: VERCEL_CALLS,
  replaces: true,
  publishesSince: [7, 0],
  change(declared, { interceptable }) {
    const changed = Object.fromEntries(
      VERCEL_CALLS.flatMap((name) => {
        const original = declared[name];
        return typeof original === 'function'
          ? [[name, interceptable(original as AnyFunction, 'ai.call')]]
          : [];
      }),
    );
    const { default: exported } = declared;
    if (exported === undefined) return changed;
    const properties: PropertyDescriptorMap = Object.getOwnPropertyDescriptors(exported as object);
    for (const [name, value] of Object.entries(changed))
      properties[name] = { enumerable: true, value };
    return { default: Object.defineProperties({}, properties) };
  },
};

const TANSTACK_CALLS = {
  chat: 'chat',
  embed: 'embed',
  decide: 'evaluate',
  summarize: 'summarize',
  generateImage: 'generateImage',
  generateSpeech: 'generateSpeech',
  generateTranscription: 'generateTranscription',
  generateAudio: 'generateAudio',
};

const tanStackAi = Object.entries(TANSTACK_CALLS).map(([name, folder]): LibraryFile => ({
  library: '@tanstack/ai',
  integration: 'TanStackAI',
  file: new RegExp(`/@tanstack/ai/dist/esm/activities/${folder}/index\\.js$`),
  bindings: [name],
  replaces: true,
  change({ [name]: original }, { interceptable }) {
    return typeof original === 'function'
      ? { [name]: interceptable(original as AnyFunction, `tanstack.${name}`) }
      : undefined;
  },
}));

/** The functions of `names` that a file exports, which all make a request with pi-ai. */
const piAiFunctions = (file: RegExp, names: readonly string[]): LibraryFile => ({
  library: '@earendil-works/pi-ai',
  integration: 'PiAi',
  file,
  bindings: names,
  replaces: true,
  constants: names,
  change: (declared, { interceptable }) =>
    Object.fromEntries(
      names.flatMap((name) => {
        const original = declared[name];
        return typeof original === 'function'
          ? [[name, interceptable(original as AnyFunction, 'pi-ai.request')]]
          : [];
      }),
    ),
});

const PI_MODELS = [
  'stream',
  'streamSimple',
  'streamDeferred',
  'complete',
  'completeSimple',
  'fetchDeferred',
];

const pi: LibraryFile[] = [
  clientFile(
    '@earendil-works/pi-ai',
    'PiAi',
    'dist/models',
    'ModelsImpl',
    Object.fromEntries(PI_MODELS.map((name) => [name, 'pi-ai.request'])),
  ),
  piAiFunctions(/\/@earendil-works\/pi-ai\/dist\/compat\.js$/, [
    'stream',
    'streamSimple',
    'complete',
    'completeSimple',
  ]),
  piAiFunctions(/\/@earendil-works\/pi-ai\/dist\/api\/[\w-]+\.js$/, ['stream', 'streamSimple']),
  {
    library: '@earendil-works/pi-durable',
    integration: 'PiDurable',
    file: /\/@earendil-works\/pi-durable\/dist\/harness\/harness\.js$/,
    bindings: ['Harness'],
    change({ Harness }, { intercept }) {
      intercept(Harness as Interceptable, 'open', 'pi-durable.open');
      return undefined;
    },
  },
];

const langChain: LibraryFile[] = [
  {
    library: '@langchain/core',
    integration: 'LangChain',
    file: /\/@langchain\/core\/dist\/callbacks\/manager\.c?js$/,
    bindings: ['CallbackManager'],
    change({ CallbackManager }, { intercept }) {
      intercept(CallbackManager as Interceptable, '_configureSync', 'langchain.configure');
      return undefined;
    },
  },
  clientFile('@langchain/core', 'LangChain', 'dist/language_models/chat_models', 'BaseChatModel', {
    _generateUncached: 'langchain.generate',
    _streamIterator: 'langchain.stream',
  }),
  clientFile('@langchain/core', 'LangChain', 'dist/decisions/base', 'BaseDecisionModel', {
    invoke: 'langchain.decide',
  }),
  clientFile('@langchain/core', 'LangChain', 'dist/tools/index', 'StructuredTool', {
    call: 'langchain.tool',
  }),
  clientFile('@langchain/langgraph', 'LangGraph', 'dist/pregel/index', 'Pregel', {
    invoke: 'langgraph.run',
    stream: 'langgraph.run',
  }),
];

const PROTOCOL = { connect: 'mcp.connect', setRequestHandler: 'mcp.protocol' };
const MCP_SERVER = {
  tool: 'mcp.tool_execution',
  registerTool: 'mcp.tool_execution',
  resource: 'mcp.resource_execution',
  registerResource: 'mcp.resource_execution',
  prompt: 'mcp.prompt_execution',
  registerPrompt: 'mcp.prompt_execution',
};

const mcp: LibraryFile[] = [
  clientFile(
    '@modelcontextprotocol/sdk',
    'Mcp',
    'dist/(?:esm|cjs)/shared/protocol',
    'Protocol',
    PROTOCOL,
  ),
  clientFile(
    '@modelcontextprotocol/sdk',
    'Mcp',
    'dist/(?:esm|cjs)/experimental/tasks/mcp-server',
    'ExperimentalMcpServerTasks',
    { registerToolTask: 'mcp.tool_execution' },
  ),
  clientFile(
    '@modelcontextprotocol/sdk',
    'Mcp',
    'dist/(?:esm|cjs)/server/mcp',
    'McpServer',
    MCP_SERVER,
  ),
  clientFile('@modelcontextprotocol/server', 'Mcp', 'dist/src-[\\w-]+', 'Protocol', PROTOCOL),
  clientFile('@modelcontextprotocol/server', 'Mcp', 'dist/mcp-[\\w-]+', 'McpServer', MCP_SERVER),
  clientFile('@modelcontextprotocol/client', 'Mcp', 'dist/src-[\\w-]+', 'Protocol', PROTOCOL),
];

const mastra: LibraryFile = {
  library: '@mastra/core',
  integration: 'Mastra',
  file: /\/@mastra\/core\/dist\/(?:[\w.-]+\/)?mastra-[\w-]+\.(?:c|m)?js$/,
  bindings: ['Mastra'],
  change({ Mastra }, { intercept }) {
    intercept(prototypeOf(Mastra), 'setLogger', 'mastra.ready');
    intercept(prototypeOf(Mastra), '__registerFsObservability', 'mastra.observability');
    return undefined;
  },
};

export const AI_LIBRARIES: readonly LibraryFile[] = [
  ...providers,
  vercelAi,
  ...tanStackAi,
  ...pi,
  mastra,
  ...langChain,
  ...mcp,
];
