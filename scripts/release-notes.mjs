import { randomUUID } from 'node:crypto'
import { appendFileSync, readFileSync } from 'node:fs'

const tag = process.argv[2]
if (!/^v[0-9][0-9A-Za-z.+-]*$/.test(tag ?? '')) {
  console.error('Expected a version tag such as v0.3.2')
  process.exit(1)
}

const path = `docs/releases/${tag}.md`
try {
  const body = readFileSync(path, 'utf8').trim().replaceAll('\r\n', '\n')
  if (!body) throw new Error('empty release notes')
  if (process.env.GITHUB_OUTPUT) {
    const end = randomUUID()
    appendFileSync(process.env.GITHUB_OUTPUT, `body<<${end}\n${body}\n${end}\n`)
  } else {
    console.log(body)
  }
} catch (error) {
  console.error(`Cannot prepare release ${tag}. Check ${path}. ${error.message}`)
  process.exitCode = 1
}
