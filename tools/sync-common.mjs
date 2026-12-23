// Copies lib/common.mjs into every skill, so each skill folder also works on its own.
import fs from 'node:fs';
const root = new URL('../', import.meta.url);
for (const s of fs.readdirSync(new URL('skills/', root)))
  fs.copyFileSync(new URL('lib/common.mjs', root), new URL(`skills/${s}/scripts/common.mjs`, root));
console.log('synced');
