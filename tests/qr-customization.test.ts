import test from 'node:test'
import assert from 'node:assert/strict'
import QRCode from 'qrcode'

const url='https://slotgo.ru/book/newtest'

test('booking QR can be generated as a PNG data URL with custom colors',async()=>{
 const png=await QRCode.toDataURL(url,{width:512,margin:4,errorCorrectionLevel:'H',color:{dark:'#6D4AFF',light:'#FFFFFF'}})
 assert.match(png,/^data:image\/png;base64,/)
 assert.ok(png.length>500)
})

test('booking QR can be exported as scalable SVG',async()=>{
 const svg=await QRCode.toString(url,{type:'svg',width:900,margin:4,errorCorrectionLevel:'H',color:{dark:'#145B50',light:'#F0FAF7'}})
 assert.match(svg,/^<svg/)
 assert.match(svg,/#145B50/i)
 assert.match(svg,/#F0FAF7/i)
})
