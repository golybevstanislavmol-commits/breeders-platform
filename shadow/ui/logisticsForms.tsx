import { useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { useMutation, useQuery } from '@tanstack/react-query';
import { query } from './query';
import { formBody } from './formBody';
import { enter } from './motion';

const runs = '/admin/delivery/runs';
const pickup = '/admin/checkout';

async function content(root:HTMLElement, response:Response, path:string) {
  if ((!response.ok && ![409,422].includes(response.status)) || new URL(response.url).pathname!==path)
    throw Error('session');
  const document = new DOMParser().parseFromString(await response.text(),'text/html');
  const next = document.querySelector<HTMLElement>('.ll-logistics');
  if (!next || !root.dataset.scope || next.dataset.scope!==root.dataset.scope || next.querySelector('script'))
    throw Error('session');
  return next;
}

function Notice({error,text}:{error?:boolean; text:string}) {
  const ref=useRef<HTMLParagraphElement>(null);
  useLayoutEffect(()=>{
    if (!ref.current || !text) return;
    enter(ref.current);
    if (error) ref.current.scrollIntoView({block:'nearest'});
  },[error,text]);
  return text?<p ref={ref} role={error?'alert':'status'}>{text}</p>:null;
}

function Pickup({root}:{root:HTMLElement}) {
  const form = root.querySelector<HTMLFormElement>('.co-admin')!;
  const {mutate,isPending,isError,data}=useMutation({
    retry:false,
    mutationFn:async()=>{
      const body=formBody(form);
      const response=await fetch(pickup,{method:'POST',mode:'same-origin',credentials:'same-origin',
        body,signal:AbortSignal.timeout(30000)});
      const page=await content(root,response,pickup);
      const fresh=page.querySelector<HTMLFormElement>('.co-admin');
      if (!fresh || !form.isConnected || formBody(fresh).get('token')!==body.get('token')) throw Error('session');
      if (!response.ok) {
        const message=page.querySelector('[role=alert]')?.textContent;
        if (!message) throw Error('validation');
        return {error:true,text:message};
      }
      // The saved revision is supplied by the server. Do not replace the
      // current draft with an unrelated settings page or a login redirect.
      if (!response.redirected || !formBody(fresh).get('revision')) throw Error('unconfirmed');
      const details=fresh.querySelector('details');
      if (details) details.open=!!form.querySelector('details')?.open;
      form.replaceWith(fresh);
      if (document.activeElement===document.body)
        fresh.querySelector('button')?.focus({preventScroll:true});
      enter(fresh);
      return {error:false,text:'Настройки сохранены.'};
    },
    onSettled:()=>{
      form.inert=false;
      form.removeAttribute('aria-busy');
      if (form.isConnected && document.activeElement===document.body)
        form.querySelector('button')?.focus({preventScroll:true});
    }
  },query);
  useLayoutEffect(()=>{
    const submit=(event:SubmitEvent)=>{
      event.preventDefault();
      if (form.inert) return;
      form.inert=true;
      form.setAttribute('aria-busy','true');
      root.querySelector('.ll-pickup > [role=alert]')?.remove();
      mutate();
    };
    form.addEventListener('submit',submit);
    return ()=>form.removeEventListener('submit',submit);
  },[form,root,mutate]);
  if (isError) return <Notice error text="Сохранение не подтверждено. Проверьте настройки в другой вкладке. Черновик остался на странице."/>;
  if (isPending) return <Notice text="Сохраняем настройки…"/>;
  return data?<Notice {...data}/>:null;
}

type Read = { id:number; url:URL; back:boolean; focus:string };

function Runs({root}:{root:HTMLElement}) {
  const serial=useRef(0);
  const [job,setJob]=useState<Read>();
  const {data,error}=useQuery({
    queryKey:['logistics-runs',job?.id],
    enabled:!!job,
    queryFn:async({signal})=>{
      const response=await fetch(job!.url,{signal,mode:'same-origin',credentials:'same-origin',redirect:'error'});
      const next=await content(root,response,runs);
      if (!next.querySelector('form.filters') || !next.querySelector('h1')) throw Error('invalid');
      return next;
    }
  },query);

  useLayoutEffect(()=>{
    const controller=new AbortController();
    const {signal}=controller;
    const load=(url:URL,back=false,focus='')=>setJob({url,back,focus,id:++serial.current});
    root.addEventListener('submit',event=>{
      if (!(event.target instanceof HTMLFormElement) || !event.target.matches('.filters')) return;
      event.preventDefault();
      const url=new URL(runs,location.href);
      url.search=formBody(event.target).toString();
      load(url,false,'button');
    },{signal});
    root.addEventListener('click',event=>{
      if (!(event.target instanceof Element) || event.button!==0 || event.defaultPrevented ||
          event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
      const link=event.target.closest<HTMLAnchorElement>('p.filters a[href]');
      if (!link || link.origin!==location.origin || link.pathname!==runs) return;
      event.preventDefault();
      load(new URL(link.href),false,'link');
    },{signal});
    window.addEventListener('popstate',()=>{
      if (location.pathname===runs) load(new URL(location.href),true);
    },{signal});
    return ()=>controller.abort();
  },[root]);
  useLayoutEffect(()=>{
    if (!job || serial.current!==job.id) return;
    root.setAttribute('aria-busy',String(!data && !error));
    if (!data) return;
    if (!job.back && job.url.href!==location.href) {
      history.replaceState({...history.state,logisticsScroll:scrollY},'',location.href);
      history.pushState({},'',job.url);
    }
    // Keep the page's navigation, script entry and role header mounted.
    for (const el of root.querySelectorAll(':scope > section,:scope > p')) el.remove();
    root.append(...data.querySelectorAll(':scope > section,:scope > p'));
    if (job.back) scrollTo(0,history.state?.logisticsScroll || 0);
    else root.querySelector<HTMLElement>(job.focus==='link'?'a.run-selected':'form.filters button')?.focus({preventScroll:true});
    enter(root);
    setJob(undefined);
  },[data,error,job,root]);
  if (error) return <Notice error text="Не удалось загрузить рейсы. Проверьте подключение и откройте дату ещё раз."/>;
  return <Notice text={job?'Загружаем рейсы…':''}/>;
}

const root=document.querySelector<HTMLElement>('.ll-logistics');
if (root) {
  const status=document.createElement('div');
  root.querySelector(location.pathname===runs?'nav':'.ll-pickup h1')!.after(status);
  createRoot(status).render(location.pathname===runs ? <Runs root={root}/> : <Pickup root={root}/>);
}
