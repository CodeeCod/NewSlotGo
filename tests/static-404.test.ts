import test from 'node:test'
import assert from 'node:assert/strict'
import {renderNotFoundDocument} from '../server/static'

test('404 document replaces the SPA root with the branded not-found page',()=>{
  const html=renderNotFoundDocument('<!doctype html><html><head></head><body><div id="root"></div></body></html>')
  assert.ok(html.includes('<main class="slotgo-not-found" role="main">'))
  assert.ok(html.includes('class="slotgo-not-found__brand-word">Slot<span>Go</span>'))
  assert.ok(html.includes('.slotgo-not-found__brand-word{color:#17172d}'))
  assert.ok(html.includes('.slotgo-not-found__brand-word span{color:var(--sg-public-violet)}'))
  assert.ok(html.includes('<nav aria-label="Навигация"><a href="/help">Руководство</a>'))
  assert.ok(html.includes('@media(max-width:600px)'))
  assert.ok(html.includes('.slotgo-not-found__header nav{display:none}'))
  assert.ok(html.includes('height:auto!important'))
  assert.ok(!html.includes('\\\\n    .slotgo-not-found__brand-word span'))
  assert.ok(!html.includes('brand-word">Slot Go'))
  assert.ok(html.includes('<p class="slotgo-not-found__code">404</p>'))
  assert.ok(html.includes('<h1>Страница не найдена</h1>'))
  assert.ok(html.includes('<a class="slotgo-not-found__home" href="/">На главную</a>'))
  assert.ok(!html.includes('<div id="root"></div>'))
})

test('404 document retains the normal application HTML head and asset references',()=>{
  const html=renderNotFoundDocument('<!doctype html><html><head><link rel="stylesheet" href="/assets/app.css"></head><body><div id="root"></div><script src="/assets/app.js"></script></body></html>')
  assert.ok(html.includes('<link rel="stylesheet" href="/assets/app.css">'))
  assert.ok(html.includes('<script src="/assets/app.js"></script>'))
})
