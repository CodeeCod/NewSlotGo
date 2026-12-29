import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {dirname,resolve} from 'node:path'

const root=resolve(dirname(fileURLToPath(import.meta.url)),'..')
const css=readFileSync(resolve(root,'client/src/landing.css'),'utf8')

test('legal document layout overrides the dashboard main and section layout rules',()=>{
  assert.match(css,/\.sg-legalMain\s*\{[^}]*display:\s*block/)
  assert.match(css,/\.sg-legalMain\s*\{[^}]*height:\s*auto/)
  assert.match(css,/\.sg-legalSection\s*\{[^}]*display:\s*block/)
  assert.match(css,/\.sg-legalSection\s*\{[^}]*flex:\s*none/)
})
