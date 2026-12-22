import { methods } from './data-libraries.js';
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
  clientFile('@google/genai', 'GoogleGenAI', 'dist/(?:node/)?index', 'Models', {
    generateContentInternal: 'google.generate',
    generateContentStreamInternal: 'google.stream',
    embedContentInternal: 'google.embed',
  }),
  clientFile('@mistralai/mistralai', 'Mistral', '(?:esm/)?sdk/chat', 'Chat', {
    complete: 'mistral.chat',
    parse: 'mistral.chat',
    stream: 'mistral.stream',
    parseStream: 'mistral.stream',
  }),
  clientFile('@mistralai/mistralai', 'Mistral', '(?:esm/)?sdk/embeddings', 'Embeddings', {
    create: 'mistral.embeddings',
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
    'dist/(?:esm|cjs)/server/mcp',
    'McpServer',
    MCP_SERVER,
  ),
  clientFile('@modelcontextprotocol/server', 'Mcp', 'dist/src-[\\w-]+', 'Protocol', PROTOCOL),
  clientFile('@modelcontextprotocol/server', 'Mcp', 'dist/mcp-[\\w-]+', 'McpServer', MCP_SERVER),
  clientFile('@modelcontextprotocol/client', 'Mcp', 'dist/src-[\\w-]+', 'Protocol', PROTOCOL),
];

export const AI_LIBRARIES: readonly LibraryFile[] = [...providers, vercelAi, ...langChain, ...mcp];
