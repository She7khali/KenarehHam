import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/main.ts', 'src/cli.ts'],
  format: ['esm'],
  target: 'node20',
  outDir: 'dist',
  clean: true,
  sourcemap: true,
  // Workspace package ships TypeScript source: bundle it. Everything else stays external.
  noExternal: ['@kenareham/shared'],
  // Development-only embedded database: never bundle it into the production image.
  external: ['@electric-sql/pglite'],
});
