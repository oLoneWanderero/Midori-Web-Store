// Development fixtures, not a production assortment or API contract.
export const categoryFixture = {
  items: [
    {
      id: 1,
      parent_id: null,
      slug: 'care',
      name: 'Уход и красота',
      description: 'Средства для ежедневного ухода.',
    },
    {
      id: 2,
      parent_id: 1,
      slug: 'face',
      name: 'Уход за лицом',
      description: 'Очищение и уход за кожей лица.',
    },
    {
      id: 3,
      parent_id: 2,
      slug: 'cleansing',
      name: 'Очищение',
      description: 'Средства для очищения кожи.',
    },
    {
      id: 4,
      parent_id: 1,
      slug: 'body',
      name: 'Уход за телом',
      description: 'Средства для ухода за телом.',
    },
    {
      id: 5,
      parent_id: null,
      slug: 'supplements',
      name: 'Витамины и БАДы',
      description: 'Витамины, минералы и пищевые добавки.',
    },
    { id: 6, parent_id: 5, slug: 'vitamins', name: 'Витамины', description: null },
    {
      id: 7,
      parent_id: null,
      slug: 'home',
      name: 'Для дома',
      description: 'Полезные вещи для повседневной жизни.',
    },
    { id: 8, parent_id: 7, slug: 'household', name: 'Бытовые товары', description: null },
    {
      id: 9,
      parent_id: null,
      slug: 'food',
      name: 'Продукты и напитки',
      description: 'Продукты из разных уголков Азии.',
    },
    { id: 10, parent_id: 9, slug: 'tea', name: 'Чай и напитки', description: null },
  ],
}
