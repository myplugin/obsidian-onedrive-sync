// Console output for the headless CLI.
//
// `console.*` is flagged by the Obsidian community scanner (no-console), and
// that rule cannot be disabled inline. Writing to the Node stdio streams keeps
// normal CLI output without tripping the rule.

function writeLine(
  stream: { write(chunk: string): unknown },
  text: string
): void {
  stream.write(text.endsWith("\n") ? text : `${text}\n`);
}

export function writeOut(text: string): void {
  writeLine(process.stdout, text);
}

export function writeErr(text: string): void {
  writeLine(process.stderr, text);
}

export function formatUnknownError(err: unknown): string {
  if (err instanceof Error) {
    return err.stack ?? err.message;
  }
  return String(err);
}
