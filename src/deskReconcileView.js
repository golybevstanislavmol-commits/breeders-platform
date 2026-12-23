const { html, rub } = require('./html');

module.exports = function reconcileView(changes,token,action) {
  const {id,number,version,invoiceBefore,invoiceAfter,totalBefore,totalAfter,lines,commentBefore,commentAfter}=changes;
  return html`<div class="ds-head"><h1>Сверка заказа № ${id} с 1С</h1></div>
    <div class="ds-col">
      <section class="ds-box">
        <h2>Заказ 1С № ${number}</h2>
        <p class="ds-tip">${changes.unsent
          ? 'Состав, цены и счёт совпадают. Сайт обновит версию заказа без повторной отправки. Откройте редактор, проверьте черновик или внесите правки заново и сохраните заказ.'
          : 'После подтверждения сайт примет цены, серии товаров и счёт из 1С. Заказ и счёт в 1С останутся без изменений.'}</p>
        <div class="ds-pair">
          <div>На сайте · счёт № ${invoiceBefore}<div class="ds-total">${rub(totalBefore)}</div></div>
          <div>В 1С · счёт № ${invoiceAfter}<div class="ds-total">${rub(totalAfter)}</div></div>
        </div>
      </section>
      <section class="ds-box">
        <h2>Товары</h2>
        ${lines.map(line=>html`<div class="ds-item">
          <div><strong>${line.name}</strong>
            <small>${line.sku && 'Арт. '+line.sku+' · '}${line.qty} шт.</small>
            ${line.series && html`<p>Серия в 1С · ${line.series}</p>`}
          </div>
          ${line.priceBefore===line.priceAfter
            ? html`<span>За шт. · <b>${rub(line.priceAfter)}</b></span>`
            : html`<div>На сайте · ${rub(line.priceBefore)} за шт.<p>В 1С · <b>${rub(line.priceAfter)}</b> за шт.</p></div>`}
        </div>`)}
      </section>
      ${commentBefore!==commentAfter && html`<section class="ds-box">
        <h2>Комментарий к заказу в 1С изменился</h2>
        <div><b>При прошлой сверке</b><p>${commentBefore||'Без комментария'}</p></div>
        <div><b>Сейчас в 1С</b><p>${commentAfter||'Без комментария'}</p></div>
        <p class="ds-tip">При следующей правке заказа на сайте комментарий для 1С составится заново. Проверьте важные пометки перед сохранением правки.</p>
      </section>`}
      <form method="post" action="${action}">
        <input type="hidden" name="token" value="${token}">
        <input type="hidden" name="version" value="${version}">
        <button type="submit" class="ds-btn">${changes.unsent?'Получить актуальный заказ из 1С':'Принять данные 1С на сайте'}</button>
      </form>
    </div>`;
};
