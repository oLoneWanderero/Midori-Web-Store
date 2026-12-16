import { readdir, readFile } from 'node:fs/promises'

const assets = new URL('../dist/assets/', import.meta.url)
const forbidden = ['midori:fixture-', 'fixture_session', 'Midori123', 'customer@example.com']
for (const file of await readdir(assets)) {
  if (!file.endsWith('.js')) continue
  const source = await readFile(new URL(file, assets), 'utf8')
  if (forbidden.some((marker) => source.includes(marker)))
    throw new Error(`Development fixture data found in production asset: ${file}`)
}
console.log('Production assets contain no development fixture transport or account data.')
