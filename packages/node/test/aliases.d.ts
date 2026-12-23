/** The older versions the tests run beside the current ones: their types are close enough. */
declare module 'express4' {
  export { default } from 'express';
}

declare module 'openai4' {
  export { default } from 'openai';
}

declare module 'anthropic0' {
  export { default } from '@anthropic-ai/sdk';
}

declare module 'koa2' {
  export { default } from 'koa';
}

declare module 'mysql2legacy' {
  export { default } from 'mysql2';
}

declare module 'nodecron3' {
  const nodeCron: {
    schedule(
      expression: string,
      task: () => unknown,
      options?: { name?: string; timezone?: string },
    ): { now(): void; stop(): void };
  };
  export default nodeCron;
}
