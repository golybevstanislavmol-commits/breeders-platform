const {html,date}=require('./html');
const H=require('./services/v2/home');
const {article}=require('./services/v2/homeReviews');
const {program}=require('./services/v2/led');
const checked=flag=>flag&&'checked';
const btn=(key,label)=>html`<button class="btn" name="action" value="${key}">${label}</button>`;
const id=(value,key='id')=>html`<input type="hidden" name="${key}" value="${value}">`;
const flag=(name,label,on)=>html`<label class="check"><input type="checkbox" name="${name}" value="1" ${checked(on)}> ${label}</label>`;
const photo=html`<label>Фото<input type="file" name="file" accept="image/png,image/jpeg,image/webp"></label>`;
const urls={repeat:'/app/repeat',points:'/app/home/points',kennels:'/app/home/kennels',calendar:'/app/home/pets',
  families:'/app/home/families',favorites:'/app/shop/saved',promo:'/app/shop',reviews:'/app/reviews',contact:'/help'};
function links(kind){
  const result={...urls};
  if(kind==='owner'){
    delete result.kennels;delete result.families;
  }else{
    result.calendar='/app/site/calendar';
    result.promo='/app/home/promotions';
  }
  return result;
}
function settings(kind,prefs){
  return html`<h1>Настроить кабинет</h1>
    <form method="post" class="form panel">${kind==='breeder'&&html`<label>При следующем входе<select name="start">
    ${Object.entries(H.starts).map(([key,label])=>html`<option value="${key}" ${prefs.start===key&&'selected'}>${label}</option>`)}
    </select></label>`}<h2>Показывать в кабинете</h2>
    ${Object.keys(links(kind)).map(k=>flag(k,H.blocks[k],prefs.blocks.includes(k)))}${btn('save','Сохранить')}</form>
    <a href="/app/checkout/addresses">Адреса и получатели</a> · <a href="/app/home/privacy">Мои данные и выход</a>`;
}
function dashboard({user,iam},prefs,orders,q){
  const available=links(iam.kind);
  return html`<h1>Здравствуйте, ${user.name.split(' ')[0]}</h1>
    ${H.orderLine(orders,false)}
    <section class="panel"><h2>Мой кабинет</h2>
      ${Object.entries(available).filter(([key])=>prefs.blocks.includes(key)).map(([key,url])=>html`
        <p><a href="${url}">${key==='calendar'&&iam.kind==='owner'?'Мои питомцы и календарь':H.blocks[key]}</a>
        ${key==='points'&&html` · ${q.balance} баллов · ${q.tier.name}`}</p>`)}
      <details><summary>Все разделы</summary>
        <p><a href="/app/orders">Заказы и возвраты</a></p>
        ${Object.entries(available).map(([key,url])=>html`<p><a href="${url}">${H.blocks[key]}</a></p>`)}
        <p><a href="/app/checkout/addresses">Контакты и адреса</a></p>
        <a href="/app/home/privacy">Мои данные и выход</a>
      </details></section><a href="/app/home/settings">Настроить кабинет</a>`;
}
function families(q,rows,user){
  const rules=(kind,label,path)=>{
    const p=program(q.tier,kind);
    return html`<section class="panel"><a href="${path}">${label}</a>
      <p>За первую оплаченную и отгруженную покупку · ${p.first} баллов. Начисление ${p.rateBps/100}% с заказа № ${p.from}.
      ${p.months?'Срок — '+p.months+' мес. от первой покупки.':'Без ограничения срока.'}</p></section>`;
  };
  return html`<h1>Приглашения</h1>${rules('owner','Пригласить владельца','/app/invitations')}
    ${rules('breeder','Пригласить коллегу','/app/home/colleague')}
    <h2>Приглашённые семьи</h2>
    ${rows.map(r=>html`<section class="panel"><h3>${r.pet||'Малыш'} · ${r.state}</h3>
      <p>${r.first_buy?'Первая покупка состоялась':'Пока нет подтверждённой покупки'} · ${r.points} баллов</p></section>`)}`;
}
const careDate=d=>d.split('-').reverse().join('.');
const careNames=channels=>channels.includes('telegram')
  ?channels.includes('email')?'Telegram и электронная почта':'Telegram':'Электронная почта';
function careSummary(e){
  if(e.done)return 'Выполнено';
  if(e.pending?.length)return 'Напомним '+careDate(e.noticeDay)+' в 10:00 МСК · '+careNames(e.pending);
  if(e.queued?.length)return 'В очереди на отправку · '+careNames(e.queued);
  if(e.sent?.length)return 'Напоминание отправлено · '+careNames(e.sent);
  if(e.past)return 'Время напоминания прошло. Выберите новую дату.';
  return 'Только в календаре';
}
function careCalendar(p,events,available){
  const fields=e=>html`${id(p.id,'petId')}${e.id&&html`${id(e.id)}${id(e.stamp,'stamp')}`}`;
  const editor=e=>html`<form class="form care-editor" method="post">${fields(e)}
    <label>Событие<input name="title" value="${e.title}" placeholder="Прививка, осмотр, уход" maxlength="180" required></label>
    <div class="care-dates">
      <label>Дата события<input type="date" name="date" value="${e.day}" required></label>
      ${available.length>0&&html`<label>За сколько дней напомнить<input type="number" name="lead" min="0" max="365"
        inputmode="numeric" value="${e.lead_days??1}" required></label>`}
    </div>
    ${available.length>0&&html`<fieldset><legend>Куда напомнить</legend>
      ${available.includes('telegram')&&flag('telegram','Telegram',e.pending?.includes('telegram'))}
      ${available.includes('email')&&flag('email','Электронная почта',e.pending?.includes('email'))}
      <p>0 дней — в день события. Отправка в 10:00 МСК.</p>
    </fieldset>
    <div class="care-preview"><span>После сохранения</span>
      <output aria-live="polite">${e.pending?.length?careSummary(e):'Только в календаре'}</output>
    </div>`}
    ${btn('event',e.id?'Сохранить изменения':'Сохранить событие')}
  </form>`;
  return html`<section class="care-calendar" id="care" aria-labelledby="care-heading">
    <h3 id="care-heading">Календарь ухода</h3>
    <p>События видны только вам. Выберите каналы для каждого события, если хотите получить напоминание.</p>
    <div class="care-channels">
      <span>${available.length?'Каналы напоминаний':'Каналы пока не подключены'}</span>
      ${available.length>0&&html`<strong>${careNames(available)}</strong>`}
      <a href="/app/orders/notifications">Настроить каналы</a>
    </div>
    <details class="care-add" ${!events.length&&'open'}><summary>Добавить событие</summary>${editor({})}</details>
    ${events.map(e=>html`<article class="care-entry">
      <time datetime="${e.day}">${careDate(e.day)}</time><h4>${e.title}</h4>
      <p class="${e.pending.length?'care-live':''}">${careSummary(e)}</p>
      <details><summary>${e.done?'Запланировать снова':'Изменить'}</summary>
        ${editor(e.done?{title:e.title}:e)}
      </details>
      <form class="care-actions" method="post">${fields(e)}
        ${!e.done&&html`<button class="btn small" name="action" value="done">Выполнено</button>`}
        ${e.queued.length>0&&html`<button class="link" name="action" value="mute">Отключить напоминание</button>`}
        <button class="link" name="action" value="remove">Удалить</button>
      </form></article>`)}
    <a href="/app/repeat?reminders=1#calendar">Напоминания о покупке корма</a>
  </section><script src="/v2HomeCare.js" defer></script>`;
}
function petKennel(p){
  if(p.reviewing)return '';
  if(p.published)return html`<p><a href="/nurseries/${encodeURIComponent(p.slug)}">${p.published.title}</a>
    ${p.published.phone&&html`<a href="tel:${p.published.phone}">Связаться с заводчиком · ${p.published.phone}</a>`}</p>`;
  if(p.legacy_title)return html`<p><a href="/k/${encodeURIComponent(p.slug)}">${p.legacy_title} · Сайт и контакты питомника</a></p>`;
  if(p.breeder_id)return html`<p>Связь с заводчиком подтверждена</p>`;
  return p.claimed_kennel&&html`<p>${p.claimed_kennel} · Связь пока не подтверждена</p>`;
}
function pets({pets,current:p,events,products,available},token){
  const form=r=>html`<form class="form panel" method="post" enctype="multipart/form-data">
    ${id(r.id,'petId')}<label>Кличка<input name="pet" required value="${r.pet}"></label>
    <label>Вид<select name="species"><option value="dog">Собака</option><option value="cat" ${r.species==='cat'&&'selected'}>Кошка</option></select></label>
    <label>Порода<input name="breed" value="${r.breed}"></label>
    <label>Дата рождения<input type="date" name="born" value="${r.born}"></label>
    <label>Вес, кг<input type="number" step="0.001" min="0.001" name="weight" value="${r.weight_grams?r.weight_grams/1000:null}"></label>
    <label>Привычный корм<select name="food"><option value="">Не указан</option>
      ${products.map(x=>html`<option value="${x.id}" ${r.food_id===x.id&&'selected'}>${x.name} · ${x.pack}</option>`)}</select></label>
    <label>Пожелания по питанию<textarea name="diet">${r.diet}</textarea></label>${photo}${btn('pet','Сохранить питомца')}</form>`;
  return html`<link rel="stylesheet" href="/v2HomeCare.css"><h1>Мои питомцы</h1>
    ${token&&html`<section class="panel"><h2>Код передачи на 48 часов</h2>
      <p>Передайте код новой семье лично. Он показывается один раз и действует для одного получателя.</p>
      <input name="transfer" value="${token}" readonly></section>`}
    <details><summary>Принять питомца по коду</summary><form method="post" class="form">
      <label>Код передачи<input name="transfer" required></label>${btn('accept','Принять питомца')}</form></details>
    <nav class="care-pets" aria-label="Выбор питомца">${pets.map(x=>html`<a class="btn small" aria-current="${p.id===x.id?'page':'false'}" href="?id=${x.id}">${x.pet||x.breed||'Питомец'}</a>`)}</nav>
    ${p&&html`<section class="panel care-profile"><h2>${p.pet}</h2>
      ${p.pictured&&html`<img src="/app/home/pets/${p.id}/photo" alt="${p.pet}" width="180">`}
      ${petKennel(p)}
      <p><a href="/app/pets?pet=${p.id}">${p.reviewing?'Связь проверяет главный менеджер':'Проверить связь с заводчиком'}</a></p>
      ${(p.feed||p.product_id)&&html`<p>Заводчик рекомендует · ${p.feed} ${p.product_id&&html`<a href="/app/product/${p.product_id}">Открыть корм</a>`}</p>`}
      <p>${[p.breed,p.born&&p.born.split('-').reverse().join('.'),p.age,p.weight_grams&&p.weight_grams/1000+' кг',p.diet].filter(Boolean).join(' · ')}</p>
      <details><summary>Изменить</summary>${form(p)}</details>
      ${careCalendar(p,events,available)}
      <details><summary>Питомец переехал</summary><p>События и заказы останутся у вас. Напоминания прекратятся.</p>
        <form method="post">${id(p.id,'petId')}${flag('shareBasics','Создать одноразовый код для новой семьи. Передать кличку, вид, породу и дату рождения')}
        ${flag('shareFood','Добавить корм и пожелания по питанию')}${flag('sharePhoto','Добавить фотографию')}
        ${btn('archive','Перенести в архив')}</form></details>
    </section>`}
    <details ${!p&&'open'}><summary>Добавить питомца</summary>${form({})}</details>`;
}
function kennels({options,k,page,animals,litters,babies,calendar,inquiries}){
  const d=page?.draft||{};
  return html`<link rel="stylesheet" href="/v2HomeClub.css"><h1>Мой питомник</h1><nav class="home-tabs">${options.map(p=>html`<a href="?id=${p.id}" class="btn small" aria-current="${k.id===p.id?'page':'false'}">${p.title}</a>`)}</nav>
    ${k&&html`<section class="panel home-club"><h2>${k.title}</h2>
      <p>${k.species==='cat'?'Кошки и котята':'Собаки и щенки'}</p>
      <a href="/app/profile/litters?kennel=${k.id}">Помёты и наборы</a> · <a href="/app/home/families">Приглашения</a>
      <p>${[k.city,k.street,k.breeds].filter(Boolean).join(' · ')}</p>
      ${k.adults!=null&&html`<p>Взрослых · ${k.adults} · Малышей · ${k.babies}</p>`}
      ${k.food&&html`<p>Привычный корм · ${k.food} ${k.pack}</p>`}
      <form method="post" action="/app/site/switch" class="iam-actions">${id(k.id,'kennel')}
        <button class="link" name="section" value="settings">Редактор сайта</button>
        <button class="link" name="section" value="animals">Животные</button>
        <button class="link" name="section" value="gallery">Галерея</button>
        <button class="link" name="section" value="calendar">Открыть календарь</button>
        <button class="link" name="section" value="inquiries">Заявки и очередь</button>
      </form>
      <h3>Животные</h3>${animals.map(a=>html`<p>${a.name}</p>`)}
      <h3>Помёты и наборы</h3>${litters.map(a=>html`<p><a href="/app/profile/litters?id=${a.id}">${a.breed||'Помёт'} ${date(a.birth_date)}</a>
        ${a.requested>0&&html`<br>Запрошено наборов · ${a.requested} · ${a.verified_at?'Помёт подтверждён':'Помёт на проверке'}`}</p>`)}
      ${babies.map(o=>html`<form class="form" method="post">${id(k.id,'kennelId')}${id(o.id,'babyId')}
        <strong>${o.name}</strong>${o.status==='available'?html`${flag('publish','Показать на странице',o.visible)}
          ${flag('departed','Уехал домой')}${btn('baby','Применить')}`:'Не предлагается'}</form>`)}
      <h3>Календарь</h3>${calendar.map(x=>html`<p>${date(x.date)} · ${x.title}</p>`)}
      <h3>Обращения</h3>${inquiries.map(x=>html`<p><strong>${x.name||'Заявка'} · ${x.contact}</strong> · ${date(x.created_at)}
        · ${{new:'Новая',waitlist:'В очереди',matched:'Малыш подобран'}[x.status]}<br>
        ${[x.phone,x.email].filter(Boolean).join(' · ')} ${x.message}</p>`)}
      <h3>Публичная страница</h3>
      <p>${page?.published?html`<a href="/nurseries/${k.slug}">Открыть страницу клуба</a>`:'Страница клуба пока закрыта.'}
        · ${k.published?html`<a href="/k/${k.slug}">Открыть сайт питомника</a>`:'Сайт питомника закрыт.'}</p>
      <p>Публикация открывает только страницу клуба. Снятие закрывает оба адреса.</p>
      <p>Сохраните черновик перед просмотром. На странице для посетителей он появится только после публикации.</p>
      <form method="post" class="form" enctype="multipart/form-data">${id(k.id,'kennelId')}
        <label>Описание<textarea name="description">${d.description}</textarea></label>${flag('shareDescription','Показывать описание',d.shareDescription)}
        <label>Породы<input name="breeds" value="${d.breeds}"></label>${flag('shareBreeds','Показывать породы',d.shareBreeds)}
        <label>Публичный телефон<input name="phone" value="${d.phone}"></label>${flag('sharePhone','Показывать телефон',d.sharePhone)}
        ${photo}${flag('sharePhoto','Показывать фото',d.sharePhoto)}
        ${btn('draft','Сохранить черновик')}
        ${page&&html`<a href="/app/home/kennels/${k.id}/preview">Как видят посетители</a>`}
        ${flag('confirm','Подтверждаю размещение выбранных сведений')}${btn('publish','Опубликовать')}
        ${(page?.published||k.published)&&btn('unpublish','Снять с публикации оба адреса')}
      </form></section>`}
    <form class="form panel home-club" method="post"><label>Название питомника<input name="title" maxlength="120" required></label>
      <label>Вид животных<select name="species" required><option value="dog">Собаки и щенки</option><option value="cat">Кошки и котята</option></select></label>
      ${btn('create','Создать питомник')}</form>`;
}
function nursery({published:p,babies,pictured},slug,preview){
  const base=preview?'/app/home/kennels/'+preview+'/preview':'/nurseries/'+slug;
  return html`<link rel="stylesheet" href="/v2HomeClub.css">
    ${preview&&html`<aside class="iam-status">Предпросмотр черновика · <a href="/app/home/kennels?id=${preview}">Вернуться в питомник</a></aside>`}
    <div class="home-club"><h1>${p.title}</h1>
    <section class="panel">${pictured&&html`<img src="${base}/photo" width="320" alt="${p.title}">`}
      ${p.description&&html`<p>${p.description}</p>`}${p.breeds&&html`<p>${p.breeds}</p>`}
      ${p.phone&&html`<a href="tel:${p.phone}">Позвонить · ${p.phone}</a>`}</section>
    ${babies.length>0&&html`<h2>Свободные малыши</h2>`}
    ${babies.map(o=>html`<section class="panel"><h3>${o.name||'Малыш'}</h3>
      ${preview?html`<span>Задать вопрос питомнику</span>`:html`<details><summary>Задать вопрос питомнику</summary>
      <form class="form" method="post">${id(o.id,'babyId')}<label>Как с вами связаться<input name="contact" required maxlength="120"></label>
      <label>Вопрос<textarea name="message" required maxlength="500"></textarea></label>
      <p>Контакт и вопрос получит питомник «${p.title}».</p>${btn('ask','Отправить')}</form></details>`}</section>`)}</div>`;
}
function admin(rows,requests){
  return html`<h1>Кабинеты и отзывы</h1><h2>Обращения участников</h2>
    ${requests.map(r=>html`<form class="panel form" method="post">${id(r.id)}
      <strong>Обращение № ${r.id} · ${r.name} · ${r.phone}</strong>
      <p>${({correct:'Исправление данных',copy:'Копия данных',close:'Выход из клуба'})[r.action]} · ${r.note}</p>
      ${flag('verified','Личность подтверждена по проверенному каналу')}
      ${r.status==='verified'?html`<label>Текущий телефон, подтверждённый участником
        <input type="tel" name="restorePhone" autocomplete="off" required></label>
        ${btn('restore','Восстановить участие')}`:btn('verify','Подтвердить')}</form>`)}
    <h2>Модерация отзывов</h2>${rows.map(r=>html`<section class="panel">
      ${article(r,false,true)}<strong>${r.name}</strong><p>${r.report}</p><form class="form" method="post">
      ${id(r.id)}${id(r.revision,'revision')}<label>Что исправить<textarea name="reason"></textarea></label>
      ${btn('approve','Одобрить')}${btn('return','Вернуть на правку')}</form></section>`)}`;
}
module.exports={settings,dashboard,families,pets,petKennel,kennels,nursery,admin};
