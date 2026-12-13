import { readFile, writeFile } from 'node:fs/promises'
import { deploymentSpec } from '../delivery/base/spec.mjs'

const path = 'management/integration/deployment-spec.json'
const { artifact } = JSON.parse(await readFile('packaging.json', 'utf8'))
const spec = await deploymentSpec(process.cwd(), artifact.specInputs)
const generated = JSON.stringify(spec, null, 2) + '\n'

if (process.argv[2] === '--write') {
  await writeFile(path, generated)
} else if (await readFile(path, 'utf8') !== generated) {
  throw new Error(`${path} differs from the built Worker. Run node scripts/stump/deployment-spec.mjs --write after pnpm run build.`)
}
