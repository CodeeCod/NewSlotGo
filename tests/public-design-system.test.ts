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
 assert.ok(css.includes('--sg-public-violet:#5948e9'))
 assert.ok(css.includes('.sg-publicPage{'))
 assert.ok(css.includes('.sg-publicPage>.sg-publicMain{'))
 const landingCss=read('../client/src/landing.css')
 assert.ok(landingCss.includes('.sg-publicPage>.sg-legalMain{width:min(850px,90%)'))
 assert.ok(css.includes('@media(max-width:760px)'))
 assert.ok(css.includes('@media(max-width:380px)'))
 assert.ok(css.includes('@media(prefers-reduced-motion:reduce)'))
 assert.ok(!/^(?:header|main|footer|nav|section)\s*\{/m.test(css))
})

test('all public entry pages and customer booking use the shared shell',()=>{
 for(const path of ['../client/src/Landing.tsx','../client/src/Terms.tsx','../client/src/Help.tsx','../client/src/Booking.tsx']){
  const source=read(path)
  assert.ok(source.includes("from './PublicLayout'"),path)
  assert.ok(source.includes('<PublicLayout'),path)
  assert.ok(!source.includes("href:'/privacy'"),path)
 }
})

test('shared brand keeps SlotGo joined and fixes the Go accent color',()=>{
 const brand=read('../client/src/Site.tsx')
 assert.ok(brand.includes("<span style={{color:'#5948e9'}}>Go</span>"))
 assert.ok(!brand.includes('Slot Go'))
})

test('help content opts out of dashboard article and section sizing',()=>{
 const css=read('../client/src/help.css')
 assert.ok(css.includes('.helpArticle{display:block;width:100%;max-height:none;'))
 assert.ok(css.includes('.helpArticle section{display:block;min-width:0;flex:none;'))
 assert.ok(!css.includes('.helpPage{display:block!important'))
})

test('customer booking shares the public header and footer while retaining a focused booking layout',()=>{
 const source=read('../client/src/Booking.tsx')
 const css=read('../client/src/booking.css')
 assert.ok(source.includes('className="guest sg-publicBooking"'))
 assert.ok(source.includes('className="guestFooter"'))
 assert.ok(css.includes('.guestContent{width:min(940px,100%)'))
})
