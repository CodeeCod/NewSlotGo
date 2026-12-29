import {useId,useState,type ReactNode} from 'react'
import {Menu,X} from 'lucide-react'
import {Brand} from './Site'
import './public.css'

export type PublicLink={label:string;href?:string;onClick?:()=>void}

export function PublicHeader({className='',brandClassName='',navClassName='',actionsClassName='',links=[],actions}:{ 
 className?:string;brandClassName?:string;navClassName?:string;actionsClassName?:string;links?:PublicLink[];actions?:ReactNode
}){
 const [menuOpen,setMenuOpen]=useState(false)
 const navId=useId()
 const close=()=>setMenuOpen(false)
 return <header className={['sg-publicHeader',className].filter(Boolean).join(' ')}>
  <a className={['sg-publicBrand',brandClassName].filter(Boolean).join(' ')} href="/" aria-label="SlotGo — на главную" onClick={close}><Brand/></a>
  {links.length>0&&<>
   <button className="sg-publicMenuToggle" type="button" aria-label={menuOpen?'Закрыть меню':'Открыть меню'} aria-expanded={menuOpen} aria-controls={navId} onClick={()=>setMenuOpen(v=>!v)}>{menuOpen?<X/>:<Menu/>}</button>
   <nav id={navId} className={['sg-publicNav',navClassName,menuOpen?'isOpen':''].filter(Boolean).join(' ')} aria-label="Основная навигация">
    {links.map(link=>link.href?<a key={link.label} href={link.href} onClick={close}>{link.label}</a>:<button key={link.label} type="button" onClick={()=>{link.onClick?.();close()}}>{link.label}</button>)}
   </nav>
  </>}
  {actions&&<div className={['sg-publicActions',actionsClassName].filter(Boolean).join(' ')}>{actions}</div>}
 </header>
}

export function PublicFooter({className='',links=[],trailing}:{className?:string;links?:PublicLink[];trailing?:ReactNode}){
 return <footer className={['sg-publicFooter',className].filter(Boolean).join(' ')}>
  <a className="sg-publicFooterBrand" href="/" aria-label="SlotGo — на главную"><Brand/></a>
  {links.length>0&&<nav className="sg-publicFooterLinks" aria-label="Ссылки сайта">{links.map(link=><a key={link.label} href={link.href||'/'}>{link.label}</a>)}</nav>}
  {trailing&&<div className="sg-publicFooterTrailing">{trailing}</div>}
 </footer>
}

export function PublicPageIntro({eyebrow,title,description,className=''}:{eyebrow?:string;title:string;description?:string;className?:string}){
 return <section className={['sg-publicIntro',className].filter(Boolean).join(' ')}>
  {eyebrow&&<span className="sg-publicEyebrow">{eyebrow}</span>}
  <h1>{title}</h1>
  {description&&<p>{description}</p>}
 </section>
}

export function PublicContainer({children,className=''}:{children:ReactNode;className?:string}){
 return <div className={['sg-publicContainer',className].filter(Boolean).join(' ')}>{children}</div>
}

export function PublicLayout({children,className='',mainClassName='',header,footer}:{children:ReactNode;className?:string;mainClassName?:string;header:ReactNode;footer:ReactNode}){
 return <div className={['sg-publicPage',className].filter(Boolean).join(' ')}>
  {header}
  <main className={['sg-publicMain',mainClassName].filter(Boolean).join(' ')}>{children}</main>
  {footer}
 </div>
}
