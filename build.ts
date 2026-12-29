import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { aot } from 'elysia/plugin/aot/bun';

const root = import.meta.dir;
const external = new Set<string>(['pg-native', 'pg-native/*']);

interface PackageManifest {
  dependencies?: Record<string, string>;
  peerDependenciesMeta?: Record<string, { optional?: boolean } | undefined>;
}

const rootPkg = (await Bun.file(join(root, 'package.json')).json()) as PackageManifest;
const runtimeDeps = Object.keys(rootPkg.dependencies ?? {});

// 仅扫描运行时依赖目录的 optional peerDependencies，避免把 devDependencies 混入 external
const manifests = await Promise.all(
  runtimeDeps.map(async (dep) => {
    const pkgPath = join(root, 'node_modules', dep, 'package.json');
    if (!existsSync(pkgPath)) {
      return null;
    }
    return { pkgPath, manifest: (await Bun.file(pkgPath).json()) as PackageManifest };
  }),
);

for (const entry of manifests) {
  if (!entry) {
    continue;
  }
  for (const [peer, metadata] of Object.entries(entry.manifest.peerDependenciesMeta ?? {})) {
    if (!metadata?.optional) {
      continue;
    }
    try {
      Bun.resolveSync(peer, entry.pkgPath);
    } catch {
      external.add(peer);
      external.add(`${peer}/*`);
    }
  }
}

const result = await Bun.build({
  entrypoints: ['./src/index.ts'],
  target: 'bun',
  minify: {
    whitespace: true,
    syntax: true,
    identifiers: false,
  },
  sourcemap: 'none',
  plugins: [aot('./src/index.ts', { target: 'bun' })],
  compile: {
    outfile: './dist/server',
    aot: true,
    trim: true,
    autoloadDotenv: false,
    autoloadBunfig: false,
    disallowCodeGenerationFromStrings: true,
  },
  external: [...external],
});

if (!result.success) {
  for (const log of result.logs) {
    process.stderr.write(`${log.message}\n`);
  }
  process.exit(1);
}

process.stdout.write(`Built ./dist/server (${result.outputs.length} output, ${external.size} external patterns)\n`);
process.exit(0);
