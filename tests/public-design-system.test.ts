import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'

const read=(path:string)=>readFileSync(new URL(path,import.meta.url),'utf8')

test('shared public layout exposes reusable page, header, footer, container and title primitives',()=>{
 const layout=read('../client/src/PublicLayout.tsx')
 for(const component of ['PublicLayout','PublicHeader','PublicFooter','PublicPageIntro','PublicContainer'])assert.ok(layout.includes('function '+component),component)
 assert.ok(layout.includes('aria-expanded={menuOpen}'))
 assert.ok(layout.includes('aria-controls={navId}'))
 assert.ok(layout.includes('Закрыть меню'))
})

test('public design tokens and layout rules are responsive and namespaced',()=>{
 const css=read('../client/src/public.css')
 assert.match(css,/--sg-public-violet:\\s*#5948e9/)
 assert.match(css,/\\.sg-publicPage\\s*\\{[^}]*display:flex/)
 assert.match(css,/\\.sg-publicPage>\\.sg-publicMain\\s*\\{[^}]*display:block!important/)
 assert.match(css,/@media\\(max-width:760px\\)/)
 assert.match(css,/@media\\(max-width:380px\\)/)
 assert.match(css,/@media\\(prefers-reduced-motion:reduce\\)/)
 assert.doesNotMatch(css,/^(?:header|main|footer|nav|section)\\s*\\{/m)
})

test('all public entry pages and customer booking use the shared shell',()=>{
 for(const path of ['../client/src/Landing.tsx','../client/src/Terms.tsx','../client/src/Help.tsx','../client/src/Booking.tsx']){
  const source=read(path)
  assert.match(source,/from '\\.\\/PublicLayout'/,path)
  assert.match(source,/<PublicLayout\\b/,path)
 }
})

test('shared brand keeps SlotGo joined and fixes the Go accent color',()=>{
 const brand=read('../client/src/Site.tsx')
 assert.match(brand,/>Slot<span style=\\{\\{color:'#5948e9'\\}\\}>Go<\\/span><\\/span>/)
 assert.doesNotMatch(brand,/Slot Go/)
})

test('help content opts out of dashboard article and section sizing',()=>{
 const css=read('../client/src/help.css')
 assert.match(css,/\\.helpArticle\\{display:block;width:100%;max-height:none/)
 assert.match(css,/\\.helpArticle section\\{display:block;min-width:0;flex:none/)
 assert.doesNotMatch(css,/\\.helpPage\\{display:block!important/)
})