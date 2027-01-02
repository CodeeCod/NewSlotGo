import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'

const css=readFileSync(new URL('../client/src/admin.css',import.meta.url),'utf8')
const diagnostics=css.match(/\.diagnosticItem\{([^}]*)\}/)?.[1]||''

test('admin diagnostics cards override global article width and fill the monitoring panel',()=>{
 assert.match(diagnostics,/width:100%/)
 assert.match(diagnostics,/max-width:none/)
 assert.match(diagnostics,/max-height:none/)
 assert.match(diagnostics,/overflow:visible/)
 assert.match(css,/\.diagnosticsTargets[^}]*width:100%/)
})

test('diagnostics history remains horizontally scrollable on narrow screens',()=>{
 assert.match(css,/\.diagnosticsHistory \.tableWrap\{[^}]*overflow-x:auto/)
 assert.match(css,/\.diagnosticsHistory table\{min-width:900px\}/)
 assert.match(css,/@media\(max-width:900px\)\{\.diagnosticItem\{grid-template-columns:minmax\(0,1fr\) auto\}/)
})
