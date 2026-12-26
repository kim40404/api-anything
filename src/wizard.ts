import readline from 'node:readline/promises';
import { main } from './cli.js';

export interface WizardOptions {
  input?: NodeJS.ReadableStream;
  output?: NodeJS.WritableStream;
  errorOutput?: NodeJS.WritableStream;
  runCli?: (argv: string[]) => Promise<number>;
}

export const WIZARD_MENU = `api-anything — Interactive Guided Wizard

  1) Record a live website in Chromium & generate SDK + MCP server (full pipeline)
  2) Compile an existing .har network capture into TypeScript SDK + Python SDK + MCP + OpenAPI (build)
  3) Inspect inferred REST/GraphQL endpoints inside a .har file (inspect)
  4) Replay & verify generated read endpoints against the live server (verify)
`;

function cleanInput(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function normalizeUrl(raw: string): string {
  const cleaned = cleanInput(raw);
  if (!cleaned) return '';
  return /^https?:\/\//i.test(cleaned) ? cleaned : `https://${cleaned}`;
}

interface PromptSession {
  ask(prompt: string): Promise<string>;
  close(): void;
}

function createPromptSession(input: NodeJS.ReadableStream, output: NodeJS.WritableStream): PromptSession {
  const isInteractive = Boolean(
    (input as NodeJS.ReadStream).isTTY && (output as NodeJS.WriteStream).isTTY,
  );

  if (isInteractive) {
    const rl = readline.createInterface({ input, output });
    let closed = false;
    return {
      async ask(prompt: string): Promise<string> {
        if (closed) return '';
        try {
          return await rl.question(prompt);
        } catch {
          return '';
        }
      },
      close(): void {
        if (!closed) {
          closed = true;
          rl.close();
        }
      },
    };
  }

  const rl = readline.createInterface({ input, crlfDelay: Infinity });
  const buffered: string[] = [];
  const waiters: Array<(line: string | null) => void> = [];
  let streamClosed = false;
  let sessionClosed = false;

  rl.on('line', (line: string) => {
    const next = waiters.shift();
    if (next) next(line);
    else buffered.push(line);
  });

  rl.on('close', () => {
    streamClosed = true;
    while (waiters.length > 0) {
      const next = waiters.shift();
      if (next) next(null);
    }
  });

  return {
    async ask(prompt: string): Promise<string> {
      output.write(prompt);
      if (buffered.length > 0) {
        const line = buffered.shift() ?? '';
        output.write('\n');
        return line;
      }
      if (streamClosed || sessionClosed) {
        output.write('\n');
        return '';
      }
      const line = await new Promise<string | null>((resolve) => {
        waiters.push(resolve);
      });
      output.write('\n');
      return line ?? '';
    },
    close(): void {
      if (!sessionClosed) {
        sessionClosed = true;
        rl.close();
      }
    },
  };
}

/**
 * Run the beginner-friendly guided CLI wizard over interactive TTY or piped stdin.
 */
export async function runWizard(options: WizardOptions = {}): Promise<number> {
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  const errorOutput = options.errorOutput ?? process.stderr;
  const runCli = options.runCli ?? main;

  output.write(`\n${WIZARD_MENU}\n`);
  const session = createPromptSession(input, output);

  try {
    const choiceRaw = await session.ask('Select an option [1-4] (default: 1): ');
    const choice = cleanInput(choiceRaw) || '1';

    if (choice === 'q' || choice === 'quit' || choice === 'exit') {
      session.close();
      output.write('Wizard cancelled.\n');
      return 0;
    }

    if (choice === '1') {
      const url = normalizeUrl(await session.ask('Website URL (e.g. https://app.example.com): '));
      if (!url) {
        session.close();
        errorOutput.write('✖ A website URL is required.\n');
        return 1;
      }
      const outDir = cleanInput(await session.ask('Output folder (press Enter for automatic <site>-api): '));
      session.close();
      output.write('\n');
      return await runCli(outDir ? [url, '-o', outDir] : [url]);
    }

    if (choice === '2') {
      const harPath = cleanInput(await session.ask('Path to .har file (e.g. ./site.har): '));
      if (!harPath) {
        session.close();
        errorOutput.write('✖ A .har file path is required.\n');
        return 1;
      }
      const outDir = cleanInput(await session.ask('Output folder (press Enter for automatic <site>-api): '));
      session.close();
      output.write('\n');
      return await runCli(outDir ? ['build', harPath, '-o', outDir] : ['build', harPath]);
    }

    if (choice === '3') {
      const harPath = cleanInput(await session.ask('Path to .har file (e.g. ./site.har): '));
      if (!harPath) {
        session.close();
        errorOutput.write('✖ A .har file path is required.\n');
        return 1;
      }
      session.close();
      output.write('\n');
      return await runCli(['inspect', harPath]);
    }

    if (choice === '4') {
      const sdkDir = cleanInput(await session.ask('Generated SDK folder (e.g. ./shop-api): '));
      if (!sdkDir) {
        session.close();
        errorOutput.write('✖ A generated SDK folder path is required.\n');
        return 1;
      }
      const baseUrl = cleanInput(await session.ask('Override base URL (press Enter for recorded origin): '));
      session.close();
      output.write('\n');
      return await runCli(baseUrl ? ['verify', sdkDir, '--base-url', baseUrl] : ['verify', sdkDir]);
    }

    session.close();
    errorOutput.write(`✖ Invalid option "${choice}". Choose 1, 2, 3, or 4.\n`);
    return 1;
  } finally {
    session.close();
  }
}
