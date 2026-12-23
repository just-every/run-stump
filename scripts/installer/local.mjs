import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { operatorInstaller, developmentTarget, previewTarget } from '@runeditrun/rer/operator-installer';
import { selectLocalState } from '@runeditrun/rer/local/state';
import { commandAdapter as createCommandAdapter } from '@runeditrun/rer/adapter';
import { ownerDeploy } from '@runeditrun/rer/deploy';
import { localPortability } from '@runeditrun/rer/portability';
import * as model from './ui/seed.mjs';
import { refusesOlderThanErasure } from '../stump/later-backup.mjs';
import { LOCAL_ONLY } from '../stump/local-only.mjs';

export { selectLocalState };
const lifecycle = operatorInstaller({
 database: 'foundation', features: model.features,
 async prepare({ root, input, store }) {
  // export and import run prepare without answers; the saved branding stays.
  if (input.APP_NAME === undefined && input.PRIMARY_COLOR === undefined) return;
  await store.step('Saving application branding');
  // The shared company step may already have written locale and contact fields.
  const path = join(root, 'src/branding.json');
  const before = await readFile(path, 'utf8');
  const next = JSON.stringify({ ...JSON.parse(before), name: input.APP_NAME, primaryColor: input.PRIMARY_COLOR }, null, 2) + '\n';
  if (next !== before) await writeFile(path, next);
 },
});
export const adapter = lifecycle;
export const { install } = lifecycle;
export const commandAdapter = createCommandAdapter(lifecycle, {
 dev: developmentTarget, preview: previewTarget, verify: ['pnpm', ['run', 'verify:app']], deploy: ownerDeploy('deploy.json', lifecycle),
 mailOffSignIn: 'rer signin',
 // rer export and rer import: every Stump record and no token or key (scripts/stump/archive-policy.mjs).
 // A backup made before an erasure is not restored through --journal (scripts/stump/later-backup.mjs).
 portability: refusesOlderThanErasure(localPortability({ database: 'foundation', policyModule: 'scripts/stump/archive-policy.mjs', transient: ['local runtime caches and logs'] })),
 setup: { manifestFile: 'rer-setup.json' }, browserModule: 'scripts/installer/ui/seed.mjs',
 // The run site (rer build --site, rer deploy --site, RER_SITE): pages from
 // edition identity and Run data, written to an ignored folder; its domain is in deploy-site.json.
 // Docs search is Base's: the docsSearch island enhances each search field, and
 // `rer deploy --site` embeds the docs corpus and serves /docs/search.
 site: { entry: 'src/site/pages.ts', output: 'dist/site', declaration: 'deploy-site.json',
  clients: { docsSearch: 'src/modules/docs-search/client.ts' },
  runtime: { type: 'docs-search', module: 'docs-search', bindings: ['ASSETS', 'AI'], endpoint: '/docs/search', corpus: '.rer/docs-search/corpus.json' } },
 // Local dev identity: the local-only Worker entry, the build output rer build
 // scans for the dev layer.
 devIdentity: { entry: 'src/server.dev.ts', output: ['dist'] },
 localOnlyKeys: ['RER_DEV_ORIGIN', 'RER_DEV_IDENTITY', ...LOCAL_ONLY],
 product: model.product.name, input: { names: { email: 'OWNER_EMAIL', name: 'displayName' }, async defaults(root) { const branding = JSON.parse(await readFile(join(root, 'src/branding.json'), 'utf8')); return { APP_NAME: branding.name, PRIMARY_COLOR: branding.primaryColor }; } },
});
