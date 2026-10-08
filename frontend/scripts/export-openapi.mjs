import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const python = fileURLToPath(
  new URL(
    process.platform === 'win32' ? '../../.venv/Scripts/python.exe' : '../../.venv/bin/python',
    import.meta.url,
  ),
)
const result = spawnSync(
  python,
  ['-m', 'app.management.export_openapi', ...process.argv.slice(2)],
  { cwd: fileURLToPath(new URL('../../backend/', import.meta.url)), stdio: 'inherit' },
)
if (result.error) console.error('Prepare the root .venv before exporting OpenAPI.')
process.exitCode = result.status ?? 1
