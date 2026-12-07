import type { Integration, StackFrame } from '@probara/error-core';

/** The lines of the page's HTML, as the browser holds it now: what inline scripts are read from. */
function pageLines(): string[] {
  return [
    '<!DOCTYPE html>',
    '<html>',
    ...document.documentElement.innerHTML.split('\n'),
    '</html>',
  ];
}

function pageUrl(): string {
  return location.href.split('#')[0] ?? '';
}

function withLines(frame: StackFrame, lines: readonly string[], around: number): StackFrame {
  const index = (frame.lineno ?? 0) - 1;
  const line = lines[index];
  if (line === undefined || index < 0) return frame;
  return {
    ...frame,
    pre_context: lines.slice(Math.max(0, index - around), index),
    context_line: line,
    post_context: lines.slice(index + 1, index + 1 + around),
  };
}

/**
 * Adds the source lines around the frames of inline scripts, read from the page's HTML:
 * `frameContextLines` before and after the frame's line, 7 unless given. Frames of script files
 * get theirs from the uploaded source maps.
 */
export function contextLinesIntegration(options: { frameContextLines?: number } = {}): Integration {
  const around = options.frameContextLines ?? 7;
  return {
    name: 'ContextLines',
    processEvent(event) {
      if (event.exception === undefined || around <= 0) return event;
      const url = pageUrl();
      const inline = (frame: StackFrame): boolean =>
        frame.filename === url && frame.lineno !== undefined && frame.context_line === undefined;
      if (!event.exception.values.some((value) => value.stacktrace?.frames.some(inline))) {
        return event;
      }
      const lines = pageLines();
      return {
        ...event,
        exception: {
          values: event.exception.values.map((value) =>
            value.stacktrace === undefined
              ? value
              : {
                  ...value,
                  stacktrace: {
                    frames: value.stacktrace.frames.map((frame) =>
                      inline(frame) ? withLines(frame, lines, around) : frame,
                    ),
                  },
                },
          ),
        },
      };
    },
  };
}
