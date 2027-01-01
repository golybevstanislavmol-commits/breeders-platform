// Presentation only. Category names and the hierarchy come from the XML.
const icons = new Map<string, string>([
  ['Корма', 'cooking-pot'],
  ['Лакомства', 'bone'],
  ['Наполнители', 'shovel'],
  ['Ветаптека', 'stethoscope'],
  ['Средства по уходу', 'spray-can'],
  ['Кормовые добавки', 'pill-bottle'],
  ['Туалеты и принадлежности', 'layers'],
  ['Нераспределенное', 'package-open'],

  ['Сухие', 'wheat'],
  ['Влажные', 'can'],
  ['Для кошек', 'cat'],
  ['Для собак', 'dog'],
  ['Для грызунов', 'rat'],
  ['Для птиц', 'bird'],
  ['Для сельскохозяйственных животных', 'tractor'],

  ['Инструменты и расходные материалы', 'syringe'],
  ['Лекарственные препараты', 'pill'],
  ['Косметика и средства по уходу', 'soap-dispenser-droplet'],
  ['Анальгезирующие и седативные препараты', 'moon-star'],
  ['Противорвотные препараты', 'droplet-off'],
  ['Средства для наружного применения', 'bandage'],
  ['Противовоспалительные препараты', 'thermometer-snowflake'],
  ['Витамины', 'citrus'],
  ['Антимикробные препараты', 'microscope'],
  ['Противопаразитарные препараты', 'bug-off'],
  ['Контроль поведения', 'brain'],
  ['Противоопухолевые препараты', 'ribbon'],
  ['Дезинфекция и дезинсекция', 'bubbles'],
  ['Иммуномодуляторы и противовирусные препараты', 'shield-plus'],
  ['Гомеопатия', 'leaf'],
  ['Растворы', 'flask-conical']
]);

export function categoryIcon(label: string) {
  return icons.get(label) || 'layout-grid';
}

export { categoryIcon as 'module.exports' };
