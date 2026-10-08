import { mkdir, readFile, writeFile } from 'node:fs/promises'
import openapiTS, { astToString } from '@midori/api-types'
import { format, resolveConfig } from 'prettier'

const schema = new URL('../../backend/openapi.json', import.meta.url)
const output = new URL('../src/shared/api/generated/schema.d.ts', import.meta.url)
const check = process.argv.includes('--check')
if (process.argv.slice(2).some((argument) => argument !== '--check')) {
  throw new Error('Usage: node scripts/generate-api.mjs [--check]')
}

const nodes = await openapiTS(schema, { alphabetize: true })
const header =
  '// Generated from backend/openapi.json by npm run api:types. Do not edit manually.\n\n'
const expected = await format(header + astToString(nodes), {
  ...(await resolveConfig(output)),
  parser: 'typescript',
})

if (check) {
  const saved = await readFile(output, 'utf8').catch((error) => {
    if (error.code === 'ENOENT') return undefined
    throw error
  })
  if (saved?.replaceAll('\r\n', '\n') !== expected) {
    console.error('API types are missing or outdated. Run npm run api:generate.')
    process.exitCode = 1
  } else {
    console.log('API types are current.')
  }
} else {
  await mkdir(new URL('./', output), { recursive: true })
  await writeFile(output, expected)
  console.log('API types generated.')
}
