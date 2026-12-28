'use strict';
for(const box of document.querySelectorAll('[data-ship]')){
  const pick=name=>box.querySelector('[name="'+name+'"]');
  const refresh=()=>{
    const take=pick('method').value==='pickup';
    box.querySelector('[data-pickup]').hidden=!take;
    box.querySelector('[data-delivery]').hidden=take;
    box.querySelector('[data-other]').hidden=pick('recipient').value!=='other';
    const warn=pick('recipient').value!=='me'&&box.querySelector('[name="payment"]:checked')?.dataset.receipt==='1';
    box.querySelector('[data-payment-warning]').textContent=warn?'Получателю потребуется оплатить заказ':'';
  };
  box.addEventListener('change',event=>{
    refresh();
    if(['method','kennelId','addressId','point','date'].includes(event.target.name)){
      const button=box.querySelector('[name="action"][value="recalc"]');
      button.form?.requestSubmit(button);
    }
  });
  refresh();
}
