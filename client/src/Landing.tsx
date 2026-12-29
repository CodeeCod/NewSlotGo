import {useState} from 'react'
import {ArrowRight,CalendarCheck2,Check,CirclePlay,Users,Link2,ChevronLeft,ChevronRight,Plus,Scissors,CarFront} from 'lucide-react'
import {site} from './Site'
import {PublicLayout,PublicHeader,PublicFooter} from './PublicLayout'
import {Owner} from './Owner'
import type {Account} from '@shared/team'
import './landing.css'

const benefits=[
 [CalendarCheck2,'Общий календарь','Смотрите загрузку на день, переносите визиты и находите свободное время.'],
 [Users,'Команда и услуги','Настройте смены сотрудников. Для каждой услуги укажите исполнителей, цену и длительность.'],
 [Link2,'Запись по ссылке','Разместите ссылку в соцсетях или распечатайте QR-код. Клиенты сами выберут услугу, специалиста и время.']
] as const
const samples=[
 ['11','Алексей Волков','Барбер','Михаил Орлов','Стрижка','Илья Котов','Стрижка бороды'],
 ['47','Анна Соколова','Стилист','Ольга Петрова','Окрашивание','Алёна Мирова','Укладка'],
 ['12','Иван Попов','Барбер','Андрей Смирнов','Стрижка и борода','Олег Громов','Стрижка'],
 ['32','Мария Белова','Стилист','Елена Павлова','Укладка','Дарья Власова','Стрижка']
]
function Preview({demo}:{demo:()=>void}){
 return <div className="sg-stage"><div className="sg-sheet" aria-hidden="true">
 <div className="sg-bar"><strong>Календарь</strong><span>Сегодня</span><ChevronLeft/><b>15 декабря</b><ChevronRight/><i><Plus/>Новая запись</i></div>
 <div className="sg-grid"><div>{['МСК','09:00','10:00','11:00','12:00'].map(t=><small key={t}>{t}</small>)}</div>
 {samples.map(([photo,name,role,client,service,next,other],i)=><div key={photo}>
 <div className="sg-person"><img src={'./'+photo+'.jpg'} alt=""/><div>{name}<small>{role}</small></div></div>
 <div className="sg-visit" style={{top:75+[0,30,0,60][i]*1.25,height:[60,90,90,60][i]*1.25-2}}>{['09:00 – 10:00','09:30 – 11:00','09:00 – 10:30','10:00 – 11:00'][i]}<b>{client}</b>{service}</div>
 <div className="sg-visit" style={{top:225,height:73}}>11:00 – 12:00<b>{next}</b>{other}</div>
 </div>)}</div></div>
 <button aria-label="Открыть пример календаря" onClick={demo}/></div>
}
export function Landing({enter,demo}:{enter:(a:Account)=>void,demo:()=>void}){
 const [login,open]=useState(false)
 const {plans,options}=site.pricing
 const free=plans.find(p=>p.status==='active'&&!p.price)
 const [plan,choose]=useState((free||plans.find(p=>p.status==='active')!).id)
 const auth={account:null,showServices:false,set:(a:Account|null)=>{if(a)enter(a)},back:()=>open(false)}
 if(login)return <Owner {...auth} login/>
 function jump(id:string){document.getElementById(id)?.scrollIntoView({behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'})}
 const start=()=>jump('signup')
 return <PublicLayout className="sg" header={<PublicHeader className="sg-top" navClassName="sg-links" links={[
  {label:'Возможности',onClick:()=>jump('features')},
  {label:'Тарифы',onClick:()=>jump('plans')},
  {label:'Руководство',href:'/help'}
 ]} actions={<><button onClick={()=>{open(true);window.scrollTo(0,0)}}>Войти</button>{site.registration&&<button className="sg-action" onClick={start}>Регистрация</button>}</>}/>} footer={<PublicFooter className="sg-bottom" links={[
  {label:'Руководство пользователя',href:'/help'},
  {label:'Пользовательское соглашение',href:'/terms'},
  {label:'Политика конфиденциальности',href:'/privacy'}
 ]} trailing={<button onClick={()=>window.scrollTo(0,0)}>Наверх ↑</button>}/>}>
 <div className="sg-hero">
 <h1>Онлайн-запись<br/><em>для вашего бизнеса</em></h1>
 <p>Клиенты записываются в удобное время, а вы управляете расписанием, услугами и командой в одном календаре.</p>
 <div className="sg-actions">{site.registration&&<button className="sg-action" onClick={()=>{if(free)choose(free.id);start()}}>{free?'Начать бесплатно':'Создать организацию'} <ArrowRight/></button>}<button onClick={demo}><CirclePlay/>Смотреть демо</button></div>
 <Preview demo={demo}/>
 </div>
 <div className="sg-block" id="features"><h2>Всё для работы с записями</h2>
 <div className="sg-cards">{benefits.map(([Icon,title,body])=><div key={title}><Icon/><h3>{title}</h3><p>{body}</p></div>)}</div></div>
 <div className="sg-block" id="plans"><h2>Тарифы</h2>
 <p className="sg-planIntro">Каждой новой организации автоматически назначается тариф «Профессиональный» на первые 30 дней. По окончании пробного периода он продлится при достаточном балансе. Если средств не хватит, система автоматически выберет «Бизнес», если на него хватает средств, или бесплатный «Старт». При таком переходе частичного списания и новой задолженности не возникает.</p>
 <div className="sg-plans">{plans.map(p=><div key={p.id} className={p.id==='professional'?'sg-planProfessional':''}><h3>{p.name}</h3>
 <b>{p.price.toLocaleString('ru')} ₽</b> / месяц
 <p>{p.description}</p>
 <div><Check/>{p.limit?'Активных сотрудников: до '+p.limit:'Без лимита сотрудников'}</div>
 {p.online&&<div><Check/>Страница записи и QR-код</div>}
 {options.filter(o=>p.options.includes(o.id)).map(o=><div key={o.id}><Check/>{o.name}{o.id==='branches'?(p.optionLimits?.branches?`: до ${p.optionLimits.branches} филиалов`:': без ограничений'):''}</div>)}
 {p.status==='soon'?<strong>В разработке</strong>:site.registration&&<button className="sg-action" onClick={()=>{choose(p.id);start()}}>Выбрать «{p.name}»</button>}</div>)}</div></div>
 <div id="signup"><div><div className="sg-types"><Scissors/>Салоны красоты и барбершопы</div><div className="sg-types"><CarFront/>СТО, шиномонтаж и автомойки</div>
 <h2>{site.registration?'Регистрация организации':'Кабинет владельца'}</h2>
 <p>{site.registration?'Филиалы, отчёты и кабинеты сотрудников доступны на всех тарифах прототипа. После регистрации добавьте сотрудников и настройте расписание. В прототипе оплата не взимается.':'Войдите в свой аккаунт, чтобы управлять записями.'}</p></div>
 <Owner {...auth} embedded plan={plan} choose={choose}/></div>
 </PublicLayout>
}
