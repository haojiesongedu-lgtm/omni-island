import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, globSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const read = path => readFileSync(path, 'utf8')
const tag = 'v' + JSON.parse(read('package.json')).version
const notes = `docs/releases/${tag}.md`
assert.ok(read('README.md').includes(`](${notes})`), `Link README.md to ${notes}`)

for (const file of globSync(['README.md', 'docs/**/*.md', 'verification/*.md'])) {
  for (const [, href] of read(file).matchAll(/\]\(([^)]+)\)/g)) {
    if (/^(https?:|#)/.test(href)) continue
    assert.ok(existsSync(join(dirname(file), href.split('#')[0])), `${file}: broken link ${href}`)
  }
}

// Exercise the same multiline output protocol used by the four release runners.
const dir = mkdtempSync(join(tmpdir(), 'omni-notes-'))
try {
  const output = join(dir, 'output')
  const run = version => spawnSync(process.execPath, ['scripts/release-notes.mjs', version], {
    encoding: 'utf8', env: { ...process.env, GITHUB_OUTPUT: output },
  })
  const missing = run('v0.0.0-missing-test')
  assert.equal(missing.status, 1)
  assert.match(missing.stderr, /docs\/releases\/v0\.0\.0-missing-test\.md/)
  assert.ok(!existsSync(output))

  const result = run(tag)
  assert.equal(result.status, 0, result.stderr)
  const lines = read(output).trimEnd().split('\n')
  const end = lines.pop()
  assert.equal(lines.shift(), `body<<${end}`)
  assert.equal(lines.join('\n'), read(notes).trim().replaceAll('\r\n', '\n'))
  console.log(`Local Markdown links, ${tag} release body and missing tag checks passed`)
} finally {
  rmSync(dir, { recursive: true, force: true })
}
