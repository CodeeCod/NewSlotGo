import test from 'node:test'
import assert from 'node:assert/strict'
import QRCode from 'qrcode'
import {readFileSync} from 'node:fs'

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

test('branch and employee QR URLs retain their booking scope',()=>{
 const branchUrl=new URL(url)
 branchUrl.searchParams.set('branch','3')
 assert.equal(new URL(branchUrl.toString()).searchParams.get('branch'),'3')
 const staffUrl=new URL(url)
 staffUrl.searchParams.set('branch','3')
 staffUrl.searchParams.set('staff','42')
 assert.equal(new URL(staffUrl.toString()).searchParams.get('branch'),'3')
 assert.equal(new URL(staffUrl.toString()).searchParams.get('staff'),'42')
})

test('SVG QR can contain a self-contained SlotGo logo overlay',async()=>{
 const svg=await QRCode.toString(url,{type:'svg',width:900,margin:4,errorCorrectionLevel:'H'})
 const viewBox=svg.match(/viewBox="0 0 ([\d.]+) ([\d.]+)"/)
 assert.ok(viewBox,'QR SVG exposes a viewBox for a resolution-independent overlay')
 const width=Number(viewBox[1]),height=Number(viewBox[2]),base=Math.min(width,height)
 const plate=base*.25,logo=base*.18,x=(width-plate)/2,y=(height-plate)/2
 const mark='data:image/svg+xml;charset=utf-8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%3E%3C%2Fsvg%3E'
 const overlay='<rect x="'+x+'" y="'+y+'" width="'+plate+'" height="'+plate+'" fill="#FFFFFF"/><image href="'+mark+'" x="'+((width-logo)/2)+'" y="'+((height-logo)/2)+'" width="'+logo+'" height="'+logo+'"/>'
 const branded=svg.replace(/(<svg\b[^>]*>)/,'$1'+overlay)
 assert.match(branded,/<image href="data:image\/svg\+xml/)
 assert.match(branded,/<rect x=/)
})


test('QR designer supports no-logo, SlotGo and uploaded custom logo modes',()=>{
 const source=readFileSync('client/src/QrDesigner.tsx','utf8')
 assert.ok(source.includes("useState<'none'|'slotgo'|'custom'>('slotgo')"))
 assert.ok(source.includes('value="none">Без логотипа'))
 assert.ok(source.includes('value="slotgo">Логотип SlotGo'))
 assert.ok(source.includes('value="custom">Свой логотип'))
 assert.ok(source.includes('image/png,image/jpeg,image/webp,image/svg+xml'))
 assert.ok(source.includes('file.size>2*1024*1024'))
 assert.ok(source.includes('addLogoToSvg(svg,size,light,logoSrc)'))
 assert.ok(source.includes('makePng(url,size,dark,light,logoSrc)'))
})
