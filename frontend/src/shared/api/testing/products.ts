import { categoryFixture } from './categories'
import type { ProductRating } from '../../../entities/product/rating'

const unrated = (): ProductRating => ({ rating_average: null, rating_count: 0 })

const filterReferences = {
  brands: [
    { value: 'aki', label: 'Aki' },
    { value: 'mori', label: 'Mori' },
    { value: 'sora', label: 'Sora' },
  ],
  countries: [
    { value: 'JP', label: 'Япония' },
    { value: 'KR', label: 'Южная Корея' },
    { value: 'CN', label: 'Китай' },
  ],
}

const templates = [
  {
    name: 'Пенка для умывания',
    slug: 'facial-cleansing-foam',
    category: 'cleansing',
    description: 'Мягкая пенка для ежедневного очищения кожи без ощущения стянутости.',
    ingredients: 'Вода, глицерин, мягкая очищающая основа.',
    image: 'care',
    package: ['150', 'ML'],
    characteristics: [{ label: 'Тип средства', value: 'Пенка' }],
  },
  {
    name: 'Гель для умывания',
    slug: 'facial-cleansing-gel',
    category: 'cleansing',
    description: 'Лёгкий очищающий гель для ежедневного ухода за кожей лица.',
    ingredients: 'Вода, глицерин, мягкая моющая основа.',
    image: 'care',
    package: ['150', 'ML'],
    characteristics: [{ label: 'Тип средства', value: 'Гель' }],
  },
  {
    name: 'Мыло для рук',
    slug: 'hand-soap',
    category: 'body',
    description: 'Жидкое мыло для бережного ежедневного очищения рук.',
    ingredients: 'Вода, очищающая основа, глицерин.',
    image: 'care',
    package: ['250', 'ML'],
    characteristics: [{ label: 'Тип средства', value: 'Жидкое мыло' }],
  },
  {
    name: 'Крем для рук',
    slug: 'hand-cream',
    category: 'body',
    description: 'Крем с лёгкой текстурой для ежедневного ухода за кожей рук.',
    ingredients: 'Вода, глицерин, смягчающий комплекс.',
    image: 'care',
    package: ['50', 'ML'],
    characteristics: [{ label: 'Тип средства', value: 'Крем' }],
  },
  {
    name: 'Витаминный комплекс',
    slug: 'vitamin-complex',
    category: 'vitamins',
    description: 'Комплекс витаминов и минералов в удобном формате капсул.',
    ingredients: 'Витаминно-минеральный комплекс, оболочка капсулы.',
    image: 'supplements',
    package: ['30', 'PCS'],
    characteristics: [{ label: 'Форма выпуска', value: 'Капсулы' }],
  },
  {
    name: 'Витамин C',
    slug: 'vitamin-c',
    category: 'vitamins',
    description: 'Пищевая добавка с витамином C в формате капсул.',
    ingredients: 'Аскорбиновая кислота, оболочка капсулы.',
    image: 'supplements',
    package: ['30', 'PCS'],
    characteristics: [{ label: 'Форма выпуска', value: 'Капсулы' }],
  },
  {
    name: 'Кружка керамическая',
    slug: 'ceramic-mug',
    category: 'household',
    description: 'Керамическая кружка спокойного оттенка для повседневного использования.',
    ingredients: 'Глазурованная керамика.',
    image: 'home',
    package: ['300', 'ML'],
    characteristics: [{ label: 'Материал', value: 'Керамика' }],
  },
  {
    name: 'Контейнер для хранения',
    slug: 'storage-container',
    category: 'household',
    description: 'Компактный контейнер с крышкой для хранения небольших предметов.',
    ingredients: 'Полипропилен.',
    image: 'home',
    package: ['500', 'ML'],
    characteristics: [{ label: 'Материал', value: 'Полипропилен' }],
  },
  {
    name: 'Чай зелёный',
    slug: 'green-tea',
    category: 'tea',
    description: 'Зелёный листовой чай с мягким вкусом и свежим ароматом.',
    ingredients: 'Листья зелёного чая.',
    image: 'tea',
    package: ['100', 'G'],
    characteristics: [{ label: 'Вид чая', value: 'Зелёный' }],
  },
  {
    name: 'Чай улун',
    slug: 'oolong-tea',
    category: 'tea',
    description: 'Листовой улун с ровным ароматом и мягким послевкусием.',
    ingredients: 'Листья чая улун.',
    image: 'tea',
    package: ['100', 'G'],
    characteristics: [{ label: 'Вид чая', value: 'Улун' }],
  },
] as const

export type FixtureProduct = {
  id: number
  slug: string
  article?: string
  name: string
  brand: string
  brand_slug: string
  country: string
  country_code: string
  category: string
  price: string
  image_url: string
  available: boolean
  active: boolean
  template: {
    description: string
    ingredients: string
    image: string
    package: readonly [string, string]
    characteristics: readonly { label: string; value: string }[]
  }
}

type FixtureCategorySource = readonly {
  id: number
  parent_id: number | null
  slug: string
  name: string
  description: string | null
}[]

// Deterministic read-only fixtures. No stock, reservation, or checkout logic.
export const productFixtures: FixtureProduct[] = Array.from({ length: 30 }, (_, index) => {
  const template = templates[index % templates.length]!
  const brand = filterReferences.brands[index % 3]!
  const country = filterReferences.countries[Math.floor(index / 3) % 3]!
  return {
    id: index + 1,
    slug: `${template.slug}-${brand.value}-${index + 1}`,
    name: `${template.name} ${brand.label}`,
    brand: brand.label,
    brand_slug: brand.value,
    country: country.label,
    country_code: country.value,
    category: template.category,
    price: (180 + index * 75).toFixed(2),
    image_url: `/images/products/${template.image}.jpg`,
    available: index % 4 !== 0 && index % 5 !== 4,
    active: index % 5 !== 4,
    template,
  }
})

export function fixturePriceRange(source: readonly FixtureProduct[]) {
  if (!source.length) return null
  const prices = source.map((product) => Number(product.price))
  return { min: Math.min(...prices).toFixed(2), max: Math.max(...prices).toFixed(2) }
}

export const filterFixture = {
  ...filterReferences,
  price_range: fixturePriceRange(productFixtures),
}

export function fixtureProductPage(
  params: URLSearchParams,
  empty = false,
  source: readonly FixtureProduct[] = productFixtures,
  categorySource: FixtureCategorySource = categoryFixture.items,
  ratingForProduct: (productId: number) => ProductRating = unrated,
  rawAverageForProduct: (productId: number) => number | null = (id) =>
    ratingForProduct(id).rating_average,
) {
  const category = params.get('category')
  const categories = new Set<string>()
  if (category) {
    const queue = categorySource.filter((item) => item.slug === category)
    for (let index = 0; index < queue.length; index += 1) {
      const current = queue[index]!
      categories.add(current.slug)
      queue.push(...categorySource.filter((item) => item.parent_id === current.id))
    }
  }
  const q = (params.get('q') ?? '').toLocaleLowerCase('ru-RU')
  const brand = params.get('brand')
  const country = params.get('country')
  const min = params.get('price_min')
  const max = params.get('price_max')
  const minimumRating = params.get('rating_min')
  const matchesRating = (id: number) => {
    if (minimumRating === null) return true
    const average = rawAverageForProduct(id)
    return average !== null && average >= Number(minimumRating)
  }
  const items = (empty ? [] : [...source]).filter(
    (item) =>
      (!category || categories.has(item.category)) &&
      (!q || `${item.name} ${item.brand}`.toLocaleLowerCase('ru-RU').includes(q)) &&
      (!brand || item.brand_slug === brand) &&
      (!country || item.country_code === country) &&
      (!min || Number(item.price) >= Number(min)) &&
      (!max || Number(item.price) <= Number(max)) &&
      matchesRating(item.id) &&
      (params.get('in_stock') !== 'true' || item.available),
  )
  const sort = params.get('sort')
  items.sort((a, b) => {
    if (sort === 'rating_asc' || sort === 'rating_desc') {
      const left = rawAverageForProduct(a.id)
      const right = rawAverageForProduct(b.id)
      if (left === null) return right === null ? a.id - b.id : 1
      if (right === null) return -1
      return (sort === 'rating_asc' ? left - right : right - left) || a.id - b.id
    }
    return (
      (sort === 'price_asc'
        ? Number(a.price) - Number(b.price)
        : sort === 'price_desc'
          ? Number(b.price) - Number(a.price)
          : sort === 'newest'
            ? b.id - a.id
            : a.name.localeCompare(b.name, 'ru-RU')) || a.id - b.id
    )
  })
  const page = Number(params.get('page') ?? 1)
  const pageSize = Number(params.get('page_size') ?? 12)
  return {
    items: items
      .slice((page - 1) * pageSize, page * pageSize)
      .map(({ id, slug, name, brand, country, price, image_url, available }) => ({
        id,
        slug,
        name,
        brand,
        country,
        price,
        image_url,
        available,
        ...ratingForProduct(id),
      })),
    total: items.length,
    page,
    page_size: pageSize,
  }
}

export function fixtureProductDetail(
  slug: string,
  source: readonly FixtureProduct[] = productFixtures,
  categorySource: FixtureCategorySource = categoryFixture.items,
  quantityLimit?: (skuId: number) => number,
  ratingForProduct: (productId: number) => ProductRating = unrated,
) {
  const product = source.find((item) =>
    /^\d+$/.test(slug) ? String(item.id) === slug : item.slug === slug,
  )
  if (!product) return undefined
  const category = categorySource.find((item) => item.slug === product.category)!
  const productPackage = product.template.package
  return {
    id: product.id,
    slug: product.slug,
    name: product.name,
    brand: product.brand,
    country: product.country,
    ...ratingForProduct(product.id),
    manufacturer: `${product.brand} Goods`,
    description: product.template.description,
    ingredients: product.template.ingredients,
    category: { slug: category.slug, name: category.name },
    images: [
      {
        id: product.id * 10 + 1,
        url: product.image_url,
        alt: `${product.name} — основной вид`,
        is_primary: true,
      },
    ],
    sku: {
      id: product.id * 10 + 1,
      sku: product.article ?? `MID-${String(product.id).padStart(3, '0')}`,
      net_quantity: productPackage[0],
      net_unit: productPackage[1],
      price: product.price,
      available: product.available,
      max_quantity: product.available ? (quantityLimit?.(product.id * 10 + 1) ?? 99) : 0,
      is_active: product.active,
    },
    characteristics: [...product.template.characteristics],
  }
}
