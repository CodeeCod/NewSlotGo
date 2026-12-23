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
export function QrDesigner({url,slug}:{url:string,slug:string}){
 const [preset,setPreset]=useState('purple')
 const [dark,setDark]=useState('#6D4AFF')
 const [light,setLight]=useState('#FFFFFF')
 const [size,setSize]=useState(900)
 const [caption,setCaption]=useState('Запишитесь онлайн')
 const [showCaption,setShowCaption]=useState(true)
 const [data,setData]=useState('')
 const [error,setError]=useState('')
 const [busy,setBusy]=useState(false)
 const contrast=useMemo(()=>{
  const lum=(hex:string)=>{const rgb=hex.match(/[0-9a-f]{2}/gi)?.map(v=>parseInt(v,16)/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4)||[0,0,0];return .2126*rgb[0]+.7152*rgb[1]+.0722*rgb[2]}
  const a=lum(dark),b=lum(light);return (Math.max(a,b)+.05)/(Math.min(a,b)+.05)
 },[dark,light])
 useEffect(()=>{
  let active=true
  QRCode.toDataURL(url,{width:size,margin:4,errorCorrectionLevel:'H',color:{dark,light}}).then(value=>{if(active){setData(value);setError('')}}).catch(()=>{if(active)setError('Не удалось создать QR-код.')})
  return ()=>{active=false}
 },[url,size,dark,light])
 function choose(id:string){const item=presets.find(p=>p.id===id);setPreset(id);if(item){setDark(item.dark);setLight(item.light)}}
 function reset(){choose('purple');setSize(900);setCaption('Запишитесь онлайн');setShowCaption(true)}
 async function downloadSvg(){
  setBusy(true);setError('')
  try{
   const svg=await QRCode.toString(url,{type:'svg',width:size,margin:4,errorCorrectionLevel:'H',color:{dark,light}})
   const blob=new Blob([svg],{type:'image/svg+xml;charset=utf-8'}),href=URL.createObjectURL(blob),a=document.createElement('a')
   a.href=href;a.download='SlotGo-'+slug+'.svg';a.click();URL.revokeObjectURL(href)
  }catch{setError('Не удалось подготовить SVG-файл.')}finally{setBusy(false)}
 }
 function print(){
  if(!data)return
  const safeCaption=showCaption?caption.replace(/[<>&"]/g,''): ''
  const win=window.open('','_blank','noopener,noreferrer')
  if(!win){setError('Разрешите всплывающие окна для печати QR-кода.');return}
  win.document.write('<!doctype html><html lang="ru"><meta charset="utf-8"><title>QR-код SlotGo</title><style>@page{size:A5;margin:15mm}body{font-family:Arial,sans-serif;display:flex;align-items:center;justify-content:center;min-height:90vh;text-align:center;color:#202033}.sheet{width:100%}img{width:75mm;height:75mm;object-fit:contain}h1{font-size:22pt;margin:12mm 0 0}</style><div class="sheet"><img src="'+data+'" alt="QR-код"><h1>'+safeCaption+'</h1><p>Онлайн-запись · SlotGo</p></div><script>window.onload=()=>window.print()<\/script></html>')
  win.document.close()
 }
 return <div className="qrDesigner">
  <div className="qrDesignerPreview"><div className="qrPaper"><img src={data} alt="Предпросмотр QR-кода для записи"/>{showCaption&&caption.trim()&&<strong>{caption}</strong>}<small>SlotGo · Онлайн-запись</small></div></div>
  <div className="qrDesignerControls">
   <h3>Настройка дизайна</h3>
   <label>Шаблон<select value={preset} onChange={e=>choose(e.target.value)}>{presets.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
   <div className="qrColorRow"><label>Цвет QR<input type="color" value={dark} onChange={e=>{setDark(e.target.value);setPreset('custom')}}/></label><label>Цвет фона<input type="color" value={light} onChange={e=>{setLight(e.target.value);setPreset('custom')}}/></label></div>
   <label>Разрешение<select value={size} onChange={e=>setSize(Number(e.target.value))}>{sizes.map(n=><option key={n} value={n}>{n} × {n} px</option>)}</select></label>
   <label className="qrCaptionToggle"><input type="checkbox" checked={showCaption} onChange={e=>setShowCaption(e.target.checked)}/> Показывать подпись</label>
   {showCaption&&<label>Подпись<input value={caption} maxLength={48} onChange={e=>setCaption(e.target.value)} placeholder="Запишитесь онлайн"/></label>}
   <small className={contrast<4.5?'qrContrastWarning':'qrContrastOk'}>{contrast<4.5?'Низкий контраст может мешать сканированию. Выберите более контрастные цвета.':'Контраст цветов подходит для надёжного сканирования.'}</small>
   {error&&<p role="alert">{error}</p>}
   <div className="qrDownloadActions"><a className="primary" href={data||undefined} download={'SlotGo-'+slug+'.png'} aria-disabled={!data}><Download/>PNG</a><button type="button" className="border" disabled={busy||!data} onClick={downloadSvg}><Download/>SVG</button><button type="button" className="border" disabled={!data} onClick={print}><Printer/>Печать A5</button><button type="button" className="border" onClick={reset}><RotateCcw/>Сбросить</button></div>
   <p className="qrHint">Ссылка внутри QR-кода не меняется при смене оформления. Для печати используйте тёмный QR на светлом фоне и проверьте сканирование перед тиражом.</p>
  </div>
 </div>
}
