import { aot } from 'elysia/plugin/aot/bun';

const result = await Bun.build({
  entrypoints: ['./src/index.ts'],
  target: 'bun',
  minify: {
    whitespace: true,
    syntax: true,
    identifiers: false,
  },
  sourcemap: 'none',
  plugins: [aot('./src/app.ts', { target: 'bun' })],
  compile: {
    outfile: './dist/server',
    // aot: true,
    trim: true,
    autoloadDotenv: false,
    autoloadBunfig: false,
    disallowCodeGenerationFromStrings: true,
  },
});

if (!result.success) {
  for (const log of result.logs) {
    process.stderr.write(`${log.message}\n`);
  }
  process.exit(1);
}

process.stdout.write(`Built ./dist/server (${result.outputs.length} output)\n`);
process.exit(0);
