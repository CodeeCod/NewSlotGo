import {useEffect,useMemo,useState} from 'react'
import QRCode from 'qrcode'
import {Download,Printer,RotateCcw} from 'lucide-react'

type Preset={id:string,name:string,dark:string,light:string}
const presets:Preset[]=[
 {id:'purple',name:'SlotGo Purple',dark:'#6D4AFF',light:'#FFFFFF'},
 {id:'classic',name:'Классический',dark:'#111827',light:'#FFFFFF'},
 {id:'midnight',name:'Тёмный',dark:'#FFFFFF',light:'#202033'},
 {id:'mint',name:'Свежий',dark:'#145B50',light:'#F0FAF7'},
 {id:'custom',name:'Свой цвет',dark:'#6D4AFF',light:'#FFFFFF'}
]
const sizes=[256,512,900,1200]
const logoSvg='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#7666f2"/><stop offset="1" stop-color="#4434ce"/></linearGradient></defs><rect width="64" height="64" rx="16" fill="url(#g)"/><rect x="13" y="16" width="38" height="35" rx="7" fill="#fff"/><path d="M22 12v9M42 12v9" fill="none" stroke="#fff" stroke-width="4" stroke-linecap="round"/><path d="M13 27h38" stroke="#ddd8ff" stroke-width="3"/><path d="m23 38 6 6 13-13" fill="none" stroke="#5948e9" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round"/></svg>'
const logoData='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(logoSvg)
async function makePng(url:string,size:number,dark:string,light:string,logoSrc:string|null){
 const raw=await QRCode.toDataURL(url,{width:size,margin:4,errorCorrectionLevel:'H',color:{dark,light}})
 if(!logoSrc)return raw
 const qr=new Image();qr.src=raw;await qr.decode()
 const canvas=document.createElement('canvas');canvas.width=size;canvas.height=size
 const ctx=canvas.getContext('2d');if(!ctx)throw new Error('canvas')
 ctx.drawImage(qr,0,0,size,size)
 const mark=new Image();mark.src=logoSrc;await mark.decode()
 const plate=size*.25,logo=size*.18,x=(size-plate)/2,y=(size-plate)/2,r=size*.035
 ctx.fillStyle=light;ctx.beginPath();ctx.roundRect(x,y,plate,plate,r);ctx.fill()
 ctx.drawImage(mark,(size-logo)/2,(size-logo)/2,logo,logo)
 return canvas.toDataURL('image/png')
}
function addLogoToSvg(svg:string,size:number,light:string,logoSrc:string){
 const viewBox=svg.match(/viewBox="0 0 ([\d.]+) ([\d.]+)"/)
 const width=Number(viewBox?.[1]||size),height=Number(viewBox?.[2]||size),base=Math.min(width,height)
 const plate=base*.25,logo=base*.18,x=(width-plate)/2,y=(height-plate)/2,r=base*.035
 const overlay='<rect x="'+x+'" y="'+y+'" width="'+plate+'" height="'+plate+'" rx="'+r+'" fill="'+light+'"/><image href="'+logoSrc+'" x="'+((width-logo)/2)+'" y="'+((height-logo)/2)+'" width="'+logo+'" height="'+logo+'"/>'
 return svg.replace(/(<svg\b[^>]*>)/, '$1'+overlay)
}
export function QrDesigner({url,slug,caption:initialCaption='Запишитесь онлайн',compact=false}:{url:string,slug:string,caption?:string,compact?:boolean}){
 const [preset,setPreset]=useState('purple')
 const [dark,setDark]=useState('#6D4AFF')
 const [light,setLight]=useState('#FFFFFF')
 const [size,setSize]=useState(900)
 const [caption,setCaption]=useState(initialCaption)
 const [showCaption,setShowCaption]=useState(true)
 const [logoMode,setLogoMode]=useState<'none'|'slotgo'|'custom'>('slotgo')
 const [customLogo,setCustomLogo]=useState('')
 const [logoError,setLogoError]=useState('')
 const logoSrc=logoMode==='none'?null:logoMode==='custom'?customLogo:logoData
 const [data,setData]=useState('')
 const [error,setError]=useState('')
 const [busy,setBusy]=useState(false)
 const contrast=useMemo(()=>{
  const lum=(hex:string)=>{const rgb=hex.match(/[0-9a-f]{2}/gi)?.map(v=>parseInt(v,16)/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4)||[0,0,0];return .2126*rgb[0]+.7152*rgb[1]+.0722*rgb[2]}
  const a=lum(dark),b=lum(light);return (Math.max(a,b)+.05)/(Math.min(a,b)+.05)
 },[dark,light])
 useEffect(()=>{
  let active=true
  makePng(url,size,dark,light,logoSrc).then(value=>{if(active){setData(value);setError('')}}).catch(()=>{if(active)setError('Не удалось создать QR-код.')})
  return ()=>{active=false}
 },[url,size,dark,light,logoSrc])
 function choose(id:string){const item=presets.find(p=>p.id===id);setPreset(id);if(item){setDark(item.dark);setLight(item.light)}}
 function reset(){choose('purple');setSize(900);setCaption(initialCaption);setShowCaption(true);setLogoMode('slotgo');setCustomLogo('');setLogoError('')}
 async function downloadSvg(){
  setBusy(true);setError('')
  try{
   let svg=await QRCode.toString(url,{type:'svg',width:size,margin:4,errorCorrectionLevel:'H',color:{dark,light}})
   if(logoSrc)svg=addLogoToSvg(svg,size,light,logoSrc)
   const blob=new Blob([svg],{type:'image/svg+xml;charset=utf-8'}),href=URL.createObjectURL(blob),a=document.createElement('a')
   a.href=href;a.download='SlotGo-'+slug+'.svg';a.click();window.setTimeout(()=>URL.revokeObjectURL(href),1000)
  }catch{setError('Не удалось подготовить SVG-файл.')}finally{setBusy(false)}
 }
 function print(){
  if(!data)return
  const safeCaption=showCaption?caption.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;'):''
  const win=window.open('','_blank')
  if(!win){setError('Разрешите всплывающие окна для печати QR-кода.');return}
  win.document.write('<!doctype html><html lang="ru"><meta charset="utf-8"><title>QR-код SlotGo</title><style>@page{size:A5;margin:15mm}body{font-family:Arial,sans-serif;display:flex;align-items:center;justify-content:center;min-height:90vh;text-align:center;color:#202033}.sheet{width:100%}img{width:75mm;height:75mm;object-fit:contain}h1{font-size:22pt;margin:12mm 0 0}</style><div class="sheet"><img src="'+data+'" alt="QR-код"><h1>'+safeCaption+'</h1><p>Онлайн-запись · SlotGo</p></div><script>window.onload=()=>window.print()<\\/script></html>')
  win.document.close()
 }
 return <div className="qrDesigner">
  <div className="qrDesignerPreview"><div className="qrPaper"><img src={data} alt="Предпросмотр QR-кода для записи"/>{showCaption&&caption.trim()&&<strong>{caption}</strong>}<small>SlotGo · Онлайн-запись</small></div></div>
  <div className="qrDesignerControls">
   {!compact&&<><h3>Настройка дизайна</h3>
   <label>Шаблон<select value={preset} onChange={e=>choose(e.target.value)}>{presets.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
   <div className="qrColorRow"><label>Цвет QR<input type="color" value={dark} onChange={e=>{setDark(e.target.value);setPreset('custom')}}/></label><label>Цвет фона<input type="color" value={light} onChange={e=>{setLight(e.target.value);setPreset('custom')}}/></label></div>
   <label>Разрешение<select value={size} onChange={e=>setSize(Number(e.target.value))}>{sizes.map(n=><option key={n} value={n}>{n} × {n} px</option>)}</select></label>
   <label className="qrCaptionToggle"><input type="checkbox" checked={showCaption} onChange={e=>setShowCaption(e.target.checked)}/> Показывать подпись</label>
   {showCaption&&<label>Подпись<input value={caption} maxLength={48} onChange={e=>setCaption(e.target.value)} placeholder="Запишитесь онлайн"/></label>}
   <label>Логотип в центре QR-кода<select value={logoMode} onChange={e=>{setLogoMode(e.target.value as 'none'|'slotgo'|'custom');setLogoError('')}}><option value="none">Без логотипа</option><option value="slotgo">Логотип SlotGo</option><option value="custom">Свой логотип</option></select></label>
   {logoMode==='custom'&&<label>Загрузить свой логотип<input type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" onChange={e=>{const file=e.target.files?.[0];if(!file)return;if(!['image/png','image/jpeg','image/webp','image/svg+xml'].includes(file.type)){setLogoError('Выберите PNG, JPG, WebP или SVG.');e.target.value='';return}if(file.size>2*1024*1024){setLogoError('Размер логотипа не должен превышать 2 МБ.');e.target.value='';return}const reader=new FileReader();reader.onload=()=>{setCustomLogo(String(reader.result||''));setLogoError('')};reader.onerror=()=>setLogoError('Не удалось прочитать файл.');reader.readAsDataURL(file)}}/>{logoError&&<small role="alert">{logoError}</small>}{!customLogo&&<small>PNG, JPG, WebP или SVG, до 2 МБ.</small>}</label>}
   <small className={contrast<4.5?'qrContrastWarning':'qrContrastOk'}>{contrast<4.5?'Низкий контраст может мешать сканированию. Выберите более контрастные цвета.':'Контраст цветов подходит для надёжного сканирования.'}</small></>}
   {error&&<p role="alert">{error}</p>}
   <div className="qrDownloadActions"><a className="primary" href={data||undefined} download={'SlotGo-'+slug+'.png'} aria-disabled={!data}><Download/>PNG</a><button type="button" className="border" disabled={busy||!data} onClick={downloadSvg}><Download/>SVG</button><button type="button" className="border" disabled={!data} onClick={print}><Printer/>Печать A5</button>{!compact&&<button type="button" className="border" onClick={reset}><RotateCcw/>Сбросить</button>}</div>
   {!compact&&<p className="qrHint">Ссылка внутри QR-кода не меняется при смене оформления. Логотип расположен в центре на светлой подложке; перед массовой печатью обязательно проверьте сканирование телефоном.</p>}
  </div>
 </div>
}
