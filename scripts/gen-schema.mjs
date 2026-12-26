// Writes docs/vkscope.schema.json from the schema in packages/core/src/manifest.ts.
import { writeFileSync } from 'node:fs';
import { MANIFEST_SCHEMA } from '../packages/core/dist/index.js';

writeFileSync(new URL('../docs/vkscope.schema.json', import.meta.url), JSON.stringify(MANIFEST_SCHEMA, null, 2) + '\n');
