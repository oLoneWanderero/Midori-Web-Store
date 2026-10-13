// Generated from backend/openapi.json by npm run api:types. Do not edit manually.

export interface paths {
  '/api/v1/auth/csrf': {
    parameters: {
      query?: never
      header?: never
      path?: never
      cookie?: never
    }
    /**
     * Prepare guest and signed CSRF cookies
     * @description Sets a host-only HttpOnly guest cookie and a readable signed CSRF cookie. Send its value in X-CSRF-Token, together with cookies and an allowed Origin (or Referer), on every unsafe request. Secure cookies are required in production. Valid cookies are reused; the response is never cached.
     */
    get: operations['auth_csrf']
    put?: never
    post?: never
    delete?: never
    options?: never
    head?: never
    patch?: never
    trace?: never
  }
  '/api/v1/auth/login': {
    parameters: {
      query?: never
      header?: never
      path?: never
      cookie?: never
    }
    get?: never
    put?: never
    /**
     * Create a new user session and rotate CSRF cookies
     * @description CSRF protection is required. Issues a host-only HttpOnly session cookie after commit; only its hash is stored. Replaces the current browser session and rotates guest/CSRF. Atomically merges and consumes the signed guest cart and returns the account cart with per-position outcomes. Quantities are capped by current stock and 99; unavailable guest positions are excluded. Stock is not reserved. Read /auth/me to confirm the account. Login attempts have shared account and peer-IP quotas, including successful attempts. An exhausted quota returns 429 with Retry-After in seconds before password verification.
     */
    post: operations['auth_login']
    delete?: never
    options?: never
    head?: never
    patch?: never
    trace?: never
  }
  '/api/v1/auth/logout': {
    parameters: {
      query?: never
      header?: never
      path?: never
      cookie?: never
    }
    get?: never
    put?: never
    /**
     * Revoke the current session and start a fresh guest context
     * @description CSRF protection is required. Repeating logout does not affect other devices.
     */
    post: operations['auth_logout']
    delete?: never
    options?: never
    head?: never
    patch?: never
    trace?: never
  }
  '/api/v1/auth/logout-all': {
    parameters: {
      query?: never
      header?: never
      path?: never
      cookie?: never
    }
    get?: never
    put?: never
    /**
     * Revoke all sessions belonging to the current account
     * @description A valid user session and CSRF protection are required; other accounts are unaffected.
     */
    post: operations['auth_logout_all']
    delete?: never
    options?: never
    head?: never
    patch?: never
    trace?: never
  }
  '/api/v1/auth/me': {
    parameters: {
      query?: never
      header?: never
      path?: never
      cookie?: never
    }
    /** Read the account identified by the current user session */
    get: operations['auth_me']
    put?: never
    post?: never
    delete?: never
    options?: never
    head?: never
    patch?: never
    trace?: never
  }
  '/api/v1/auth/register': {
    parameters: {
      query?: never
      header?: never
      path?: never
      cookie?: never
    }
    get?: never
    put?: never
    /**
     * Register a customer without signing in
     * @description CSRF protection is required. New and already registered addresses receive the same empty response. Existing credentials and roles are never changed.
     */
    post: operations['auth_register']
    delete?: never
    options?: never
    head?: never
    patch?: never
    trace?: never
  }
  '/api/v1/cart': {
    parameters: {
      query?: never
      header?: never
      path?: never
      cookie?: never
    }
    /**
     * Read the current guest or account cart
     * @description An absent session returns an empty cart without creating cookies or business data. A supplied user session takes precedence over a guest session and must be valid. Prices and availability are read in one catalog snapshot; stock is not reserved. Unavailable positions stay visible. Availability covers the saved quantity.
     */
    get: operations['cart_get']
    put?: never
    post?: never
    /**
     * Clear the current cart
     * @description Requires CSRF protection. An absent or empty cart is a successful no-op.
     */
    delete: operations['cart_clear']
    options?: never
    head?: never
    patch?: never
    trace?: never
  }
  '/api/v1/cart/items': {
    parameters: {
      query?: never
      header?: never
      path?: never
      cookie?: never
    }
    get?: never
    put?: never
    /**
     * Add a SKU or increment its quantity
     * @description Requires a signed guest session or a valid account session, and CSRF protection. Creates the cart lazily and adds to an existing quantity. Returns the complete cart after commit. Requires a published product, an active SKU, brand and category branch, and enough unreserved stock for the resulting quantity (1..99). Catalog data is locked for validation until commit. Does not reserve stock. Do not automatically retry POST.
     */
    post: operations['cart_add_item']
    delete?: never
    options?: never
    head?: never
    patch?: never
    trace?: never
  }
  '/api/v1/cart/items/{sku_id}': {
    parameters: {
      query?: never
      header?: never
      path?: never
      cookie?: never
    }
    get?: never
    put?: never
    post?: never
    /**
     * Remove a cart position, including an unavailable SKU
     * @description Requires CSRF protection. An absent position is a successful no-op.
     */
    delete: operations['cart_remove_item']
    options?: never
    head?: never
    /**
     * Set the absolute quantity of an existing cart position
     * @description Requires CSRF protection. Validates the new absolute quantity (1..99), product visibility and unreserved stock under catalog locks held until commit. A reduction can restore availability when stock has fallen. Conflicts leave the cart unchanged. Returns current prices and totals without reserving stock.
     */
    patch: operations['cart_set_quantity']
    trace?: never
  }
  '/api/v1/categories': {
    parameters: {
      query?: never
      header?: never
      path?: never
      cookie?: never
    }
    /**
     * List public catalog categories
     * @description Returns a flat list of active categories with active ancestors, without pagination. Every non-null parent_id references an item in the same response. Items are ordered by sort_order, then id; a child can precede its parent. Empty categories are included. IDs are positive JavaScript-safe integers. No authentication or CSRF token is required.
     */
    get: operations['categories_list']
    put?: never
    post?: never
    delete?: never
    options?: never
    head?: never
    patch?: never
    trace?: never
  }
  '/api/v1/checkout/preview': {
    parameters: {
      query?: never
      header?: never
      path?: never
      cookie?: never
    }
    get?: never
    put?: never
    /**
     * Calculate the current cart before placing a preorder
     * @description Requires CSRF protection and a signed guest or valid account session. Ownership comes only from cookies; the optional JSON body must be empty or null. Reads saved quantities, current prices and availability in one SQL snapshot. Unavailable positions remain visible with available=false; an empty cart returns 200. Does not change the cart, create an order, reserve stock or pin catalog rows. The result does not guarantee prices or availability at order creation.
     */
    post: operations['checkout_preview']
    delete?: never
    options?: never
    head?: never
    patch?: never
    trace?: never
  }
  '/api/v1/health/live': {
    parameters: {
      query?: never
      header?: never
      path?: never
      cookie?: never
    }
    /** Check that the API process responds */
    get: operations['health_live']
    put?: never
    post?: never
    delete?: never
    options?: never
    head?: never
    patch?: never
    trace?: never
  }
  '/api/v1/health/ready': {
    parameters: {
      query?: never
      header?: never
      path?: never
      cookie?: never
    }
    /** Check that PostgreSQL is reachable */
    get: operations['health_ready']
    put?: never
    post?: never
    delete?: never
    options?: never
    head?: never
    patch?: never
    trace?: never
  }
  '/api/v1/me': {
    parameters: {
      query?: never
      header?: never
      path?: never
      cookie?: never
    }
    /** Read the current user's profile */
    get: operations['profile_get']
    put?: never
    post?: never
    delete?: never
    options?: never
    head?: never
    /**
     * Update the current user's name and email
     * @description Requires a valid user session and CSRF protection. Supply name, email or both; omitted fields remain unchanged. Empty updates, null and extra fields are rejected. Email is normalized as on registration. An occupied email returns 409 only to authenticated users. A failed update changes neither field. Credentials, role, block status and session expiry cannot be changed here.
     */
    patch: operations['profile_update']
    trace?: never
  }
  '/api/v1/me/orders': {
    parameters: {
      query?: never
      header?: never
      path?: never
      cookie?: never
    }
    /**
     * List the current account's orders
     * @description Orders are owned only by the account from the session cookie. Newest first, with id descending as a stable tie breaker. Page size is 1–100, default 10. Empty or out-of-range pages retain the correct total and requested page. One SQL snapshot contains both the page and total. Contacts, items and staff data are omitted from summaries. Guest orders are not assigned by matching contacts.
     */
    get: operations['account_orders_list']
    put?: never
    post?: never
    delete?: never
    options?: never
    head?: never
    patch?: never
    trace?: never
  }
  '/api/v1/me/orders/{order_id}': {
    parameters: {
      query?: never
      header?: never
      path?: never
      cookie?: never
    }
    /**
     * Read an order owned by the current account
     * @description Returns saved contacts, item prices, totals and status history in one SQL snapshot. History contains only status and time; staff names and internal references are omitted. Malformed, unknown and foreign order IDs return the same safe 404.
     */
    get: operations['account_order_get']
    put?: never
    post?: never
    delete?: never
    options?: never
    head?: never
    patch?: never
    trace?: never
  }
  '/api/v1/me/orders/{order_id}/cancel': {
    parameters: {
      query?: never
      header?: never
      path?: never
      cookie?: never
    }
    get?: never
    put?: never
    /**
     * Cancel an owned preorder and release its reservation
     * @description Requires CSRF and a valid account session, rechecked after the account lock. Accepts no body, null or an empty object. Only NEW, ASSEMBLING and READY with a future reservation deadline can be cancelled. Order and inventory locks serialize concurrent commands. Reservation release, CANCELLED and its history commit atomically before success. Physical stock, cart and snapshots remain unchanged. Repeated cancellation or a final/expired state returns ORDER_STATE_CONFLICT. Automatic expiration is handled separately.
     */
    post: operations['account_order_cancel']
    delete?: never
    options?: never
    head?: never
    patch?: never
    trace?: never
  }
  '/api/v1/orders': {
    parameters: {
      query?: never
      header?: never
      path?: never
      cookie?: never
    }
    get?: never
    put?: never
    /**
     * Create a preorder with stock reservation
     * @description Requires CSRF and a valid signed guest or account session. The unique UUIDv4 client_request_id identifies a canonical request, not a cart. Same owner and content returns the original order with 200, even after the cart was cleared. Changed content returns 409; another owner receives 404. A new order must match the saved cart exactly. Current catalog prices and availability are checked under locks. Reservation, snapshots and cart clearing commit atomically. Payment is made at pickup; no online payment is created.
     */
    post: operations['create_order']
    delete?: never
    options?: never
    head?: never
    patch?: never
    trace?: never
  }
  '/api/v1/orders/public/{public_id}': {
    parameters: {
      query?: never
      header?: never
      path?: never
      cookie?: never
    }
    /**
     * Track a preorder by its random public link
     * @description Anonymous access by UUIDv4. Returns historical item names, quantities, prices, totals, status and reservation deadline only. Contacts, owner identifiers, internal IDs and staff history are never included. Malformed and unknown identifiers both return ORDER_NOT_FOUND. Status changes are persisted by server operations; the deadline alone does not change status.
     */
    get: operations['get_public_order']
    put?: never
    post?: never
    delete?: never
    options?: never
    head?: never
    patch?: never
    trace?: never
  }
  '/api/v1/products': {
    parameters: {
      query?: never
      header?: never
      path?: never
      cookie?: never
    }
    /**
     * Search public catalog products
     * @description Lists published products with active category ancestors, brand and SKU. Category includes active descendants; search matches a literal substring of name or brand without case sensitivity. Price bounds are inclusive decimal strings. Availability accounts for reserved stock; exact stock quantities are never returned. Sorts are stabilized by id; newest uses published_at. Page size is fixed at 12. Empty or out-of-range pages retain total and the requested page number. No authentication or CSRF token is required.
     */
    get: operations['products_list']
    put?: never
    post?: never
    delete?: never
    options?: never
    head?: never
    patch?: never
    trace?: never
  }
  '/api/v1/products/{slug}': {
    parameters: {
      query?: never
      header?: never
      path?: never
      cookie?: never
    }
    /**
     * Get a public product and its sale unit
     * @description Returns a published product with active category ancestors, brand and SKU. Unknown, hidden and incomplete cards return the same 404 response. Price and package quantity are exact decimal strings. Availability accounts for reserved stock; exact inventory quantities and barcode are never returned. Images are ordered by primary flag, position and id; no images means an empty list. No authentication or CSRF token is required.
     */
    get: operations['products_detail']
    put?: never
    post?: never
    delete?: never
    options?: never
    head?: never
    patch?: never
    trace?: never
  }
  '/api/v1/products/filters': {
    parameters: {
      query?: never
      header?: never
      path?: never
      cookie?: never
    }
    /**
     * List public catalog filter options
     * @description Returns unique brands and countries used by the entire visible catalog, including out-of-stock products. Query filters and pagination do not narrow these dictionaries. Options are ordered by label, then value. Empty catalogs return empty lists. No authentication or CSRF token is required.
     */
    get: operations['products_filters']
    put?: never
    post?: never
    delete?: never
    options?: never
    head?: never
    patch?: never
    trace?: never
  }
  '/api/v1/staff/orders': {
    parameters: {
      query?: never
      header?: never
      path?: never
      cookie?: never
    }
    /** List the staff order queue */
    get: operations['staff_orders_list']
    put?: never
    post?: never
    delete?: never
    options?: never
    head?: never
    patch?: never
    trace?: never
  }
  '/api/v1/staff/orders/{order_id}': {
    parameters: {
      query?: never
      header?: never
      path?: never
      cookie?: never
    }
    /** Read historical order details and available actions */
    get: operations['staff_order_get']
    put?: never
    post?: never
    delete?: never
    options?: never
    head?: never
    patch?: never
    trace?: never
  }
  '/api/v1/staff/orders/{order_id}/cancel': {
    parameters: {
      query?: never
      header?: never
      path?: never
      cookie?: never
    }
    get?: never
    put?: never
    /** Cancel an active preorder and release only its reservation */
    post: operations['staff_order_cancel']
    delete?: never
    options?: never
    head?: never
    patch?: never
    trace?: never
  }
  '/api/v1/staff/orders/{order_id}/complete': {
    parameters: {
      query?: never
      header?: never
      path?: never
      cookie?: never
    }
    get?: never
    put?: never
    /** Issue a READY preorder and record payment and stock sales atomically */
    post: operations['staff_order_complete']
    delete?: never
    options?: never
    head?: never
    patch?: never
    trace?: never
  }
  '/api/v1/staff/orders/{order_id}/mark-ready': {
    parameters: {
      query?: never
      header?: never
      path?: never
      cookie?: never
    }
    get?: never
    put?: never
    /** Mark an ASSEMBLING preorder ready and renew its reservation */
    post: operations['staff_order_mark_ready']
    delete?: never
    options?: never
    head?: never
    patch?: never
    trace?: never
  }
  '/api/v1/staff/orders/{order_id}/start-assembling': {
    parameters: {
      query?: never
      header?: never
      path?: never
      cookie?: never
    }
    get?: never
    put?: never
    /** Start assembling a NEW preorder */
    post: operations['staff_order_start_assembling']
    delete?: never
    options?: never
    head?: never
    patch?: never
    trace?: never
  }
}
export type webhooks = Record<string, never>
export interface components {
  schemas: {
    /** AccountOrderHistoryResponse */
    AccountOrderHistoryResponse: {
      /**
       * Created At
       * Format: date-time
       */
      created_at: string
      status: components['schemas']['OrderStatus']
    }
    /** AccountOrderPageResponse */
    AccountOrderPageResponse: {
      /** Items */
      items: components['schemas']['AccountOrderSummaryResponse'][]
      /** Page */
      page: number
      /** Page Size */
      page_size: number
      /** Total */
      total: number
    }
    /** AccountOrderResponse */
    AccountOrderResponse: {
      /** Comment */
      comment: string | null
      /**
       * Created At
       * Format: date-time
       */
      created_at: string
      /**
       * Currency
       * @default RUB
       * @constant
       */
      currency: 'RUB'
      /** Customer Name */
      customer_name: string
      /** Email */
      email: string | null
      /**
       * Fulfillment Method
       * @constant
       */
      fulfillment_method: 'PICKUP'
      /** History */
      history: components['schemas']['AccountOrderHistoryResponse'][]
      /** Id */
      id: number
      /** Items */
      items: components['schemas']['PublicOrderItemResponse'][]
      /**
       * Payment Method
       * @constant
       */
      payment_method: 'PAY_ON_PICKUP'
      /** Phone */
      phone: string
      /**
       * Public Id
       * Format: uuid
       */
      public_id: string
      /** Reserved Until */
      reserved_until: string | null
      status: components['schemas']['OrderStatus']
      /** Total */
      total: string
      /** Total Quantity */
      total_quantity: number
    }
    /** AccountOrderSummaryResponse */
    AccountOrderSummaryResponse: {
      /**
       * Created At
       * Format: date-time
       */
      created_at: string
      /**
       * Currency
       * @default RUB
       * @constant
       */
      currency: 'RUB'
      /** Id */
      id: number
      /**
       * Public Id
       * Format: uuid4
       */
      public_id: string
      /** Reserved Until */
      reserved_until: string | null
      status: components['schemas']['OrderStatus']
      /** Total */
      total: string
      /** Total Quantity */
      total_quantity: number
    }
    /** AddCartItemRequest */
    AddCartItemRequest: {
      /** Quantity */
      quantity: number
      /** Sku Id */
      sku_id: number
    }
    /** CancelAccountOrderRequest */
    CancelAccountOrderRequest: Record<string, never>
    /** CartItemResponse */
    CartItemResponse: {
      /** Available */
      available: boolean
      /** Image Url */
      image_url: string | null
      /** Line Total */
      line_total: string
      /** Name */
      name: string
      /** Product Slug */
      product_slug: string
      /** Quantity */
      quantity: number
      /** Sku Id */
      sku_id: number
      /** Unit Price */
      unit_price: string
    }
    /**
     * CartMergeSummary
     * @description Each guest position has exactly one outcome, regardless of its quantity.
     */
    CartMergeSummary: {
      /**
       * Adjusted Item Count
       * @default 0
       */
      adjusted_item_count: number
      /**
       * Guest Item Count
       * @default 0
       */
      guest_item_count: number
      /**
       * Merged Item Count
       * @default 0
       */
      merged_item_count: number
      /**
       * Removed Item Count
       * @default 0
       */
      removed_item_count: number
    }
    /** CartResponse */
    CartResponse: {
      /**
       * Currency
       * @default RUB
       * @constant
       */
      currency: 'RUB'
      /** Items */
      items: components['schemas']['CartItemResponse'][]
      /** Total */
      total: string
      /** Total Quantity */
      total_quantity: number
    }
    /** CategoriesResponse */
    CategoriesResponse: {
      /** Items */
      items: components['schemas']['CategoryResponse'][]
    }
    /** CategoryResponse */
    CategoryResponse: {
      /** Description */
      description: string | null
      /** Id */
      id: number
      /** Name */
      name: string
      /** Parent Id */
      parent_id: number | null
      /** Slug */
      slug: string
    }
    /** CheckoutPreviewRequest */
    CheckoutPreviewRequest: Record<string, never>
    /** CreateOrderRequest */
    CreateOrderRequest: {
      /**
       * Client Request Id
       * Format: uuid4
       */
      client_request_id: string
      /** Comment */
      comment?: string | null
      /** Customer Name */
      customer_name: string
      /** Email */
      email?: string | null
      /** Items */
      items: components['schemas']['AddCartItemRequest'][]
      /**
       * Payment Method
       * @constant
       */
      payment_method: 'PAY_ON_PICKUP'
      /** Phone */
      phone: string
    }
    /** CreateOrderResponse */
    CreateOrderResponse: {
      /**
       * Public Id
       * Format: uuid4
       */
      public_id: string
    }
    /** CurrentUserResponse */
    CurrentUserResponse: {
      /** Email */
      email: string
      /** Id */
      id: number
      /** Name */
      name: string
      role: components['schemas']['UserRole']
    }
    /** ErrorInfo */
    ErrorInfo: {
      /** Code */
      code: string
      /** Details */
      details: {
        [key: string]: components['schemas']['JsonValue']
      }
      /** Message */
      message: string
    }
    /** ErrorResponse */
    ErrorResponse: {
      error: components['schemas']['ErrorInfo']
      /**
       * Request Id
       * Format: uuid
       */
      request_id: string
    }
    /** FilterOptionResponse */
    FilterOptionResponse: {
      /** Label */
      label: string
      /** Value */
      value: string
    }
    /** HealthResponse */
    HealthResponse: {
      /**
       * Status
       * @constant
       */
      status: 'ok'
    }
    JsonValue: unknown
    /** LoginRequest */
    LoginRequest: {
      /**
       * Email
       * Format: email
       */
      email: string
      /**
       * Password
       * Format: password
       */
      password: string
    }
    /** LoginResponse */
    LoginResponse: {
      cart: components['schemas']['CartResponse']
      cart_merge: components['schemas']['CartMergeSummary']
    }
    /**
     * NetUnit
     * @enum {string}
     */
    NetUnit: 'G' | 'KG' | 'ML' | 'L' | 'PCS'
    /**
     * OrderActorType
     * @enum {string}
     */
    OrderActorType: 'CUSTOMER' | 'STAFF' | 'SYSTEM'
    /**
     * OrderStatus
     * @enum {string}
     */
    OrderStatus: 'NEW' | 'ASSEMBLING' | 'READY' | 'COMPLETED' | 'CANCELLED' | 'EXPIRED'
    /**
     * PaymentStatus
     * @enum {string}
     */
    PaymentStatus: 'UNPAID' | 'PAID'
    /** ProductCategoryResponse */
    ProductCategoryResponse: {
      /** Name */
      name: string
      /** Slug */
      slug: string
    }
    /** ProductCharacteristicResponse */
    ProductCharacteristicResponse: {
      /** Label */
      label: string
      /** Value */
      value: string
    }
    /** ProductDetailResponse */
    ProductDetailResponse: {
      /** Brand */
      brand: string
      category: components['schemas']['ProductCategoryResponse']
      /** Characteristics */
      characteristics: components['schemas']['ProductCharacteristicResponse'][]
      /** Country */
      country: string
      /** Description */
      description: string
      /** Id */
      id: number
      /** Images */
      images: components['schemas']['ProductImageResponse'][]
      /** Ingredients */
      ingredients: string
      /** Manufacturer */
      manufacturer: string
      /** Name */
      name: string
      sku: components['schemas']['ProductSkuResponse']
      /** Slug */
      slug: string
    }
    /** ProductFiltersResponse */
    ProductFiltersResponse: {
      /** Brands */
      brands: components['schemas']['FilterOptionResponse'][]
      /** Countries */
      countries: components['schemas']['FilterOptionResponse'][]
    }
    /** ProductImageResponse */
    ProductImageResponse: {
      /** Alt */
      alt: string
      /** Id */
      id: number
      /** Is Primary */
      is_primary: boolean
      /** Url */
      url: string
    }
    /** ProductPageResponse */
    ProductPageResponse: {
      /** Items */
      items: components['schemas']['ProductSummaryResponse'][]
      /** Page */
      page: number
      /**
       * Page Size
       * @default 12
       */
      page_size: number
      /** Total */
      total: number
    }
    /** ProductSkuResponse */
    ProductSkuResponse: {
      /** Available */
      available: boolean
      /** Id */
      id: number
      /** Is Active */
      is_active: boolean
      /** Net Quantity */
      net_quantity: string
      net_unit: components['schemas']['NetUnit']
      /** Price */
      price: string
      /** Sku */
      sku: string
    }
    /**
     * ProductSort
     * @enum {string}
     */
    ProductSort: 'name_asc' | 'price_asc' | 'price_desc' | 'newest'
    /** ProductSummaryResponse */
    ProductSummaryResponse: {
      /** Available */
      available: boolean
      /** Brand */
      brand: string
      /** Country */
      country: string
      /** Id */
      id: number
      /** Image Url */
      image_url: string
      /** Name */
      name: string
      /** Price */
      price: string
      /** Slug */
      slug: string
    }
    /** ProfileUpdateRequest */
    ProfileUpdateRequest: {
      /**
       * Email
       * Format: email
       */
      email?: string
      /** Name */
      name?: string
    }
    /** PublicOrderItemResponse */
    PublicOrderItemResponse: {
      /** Line Total */
      line_total: string
      /** Name */
      name: string
      /** Quantity */
      quantity: number
      /** Unit Price */
      unit_price: string
    }
    /** PublicOrderResponse */
    PublicOrderResponse: {
      /**
       * Created At
       * Format: date-time
       */
      created_at: string
      /**
       * Currency
       * @default RUB
       * @constant
       */
      currency: 'RUB'
      /** Items */
      items: components['schemas']['PublicOrderItemResponse'][]
      /**
       * Public Id
       * Format: uuid
       */
      public_id: string
      /** Reserved Until */
      reserved_until: string | null
      status: components['schemas']['OrderStatus']
      /** Total */
      total: string
      /** Total Quantity */
      total_quantity: number
    }
    /** RegisterRequest */
    RegisterRequest: {
      /**
       * Email
       * Format: email
       */
      email: string
      /** Name */
      name: string
      /**
       * Password
       * Format: password
       */
      password: string
    }
    /** SetCartQuantityRequest */
    SetCartQuantityRequest: {
      /** Quantity */
      quantity: number
    }
    /**
     * StaffOrderCommand
     * @enum {string}
     */
    StaffOrderCommand: 'start-assembling' | 'mark-ready' | 'complete' | 'cancel'
    /** StaffOrderHistoryResponse */
    StaffOrderHistoryResponse: {
      /** Actor Name */
      actor_name: string | null
      actor_type: components['schemas']['OrderActorType']
      /**
       * Created At
       * Format: date-time
       */
      created_at: string
      /** Id */
      id: number
      status: components['schemas']['OrderStatus']
    }
    /** StaffOrderItemResponse */
    StaffOrderItemResponse: {
      /** Article */
      article: string
      /** Line Total */
      line_total: string
      /** Name */
      name: string
      /** Quantity */
      quantity: number
      /** Sku Id */
      sku_id: number
      /** Unit Price */
      unit_price: string
    }
    /** StaffOrderPageResponse */
    StaffOrderPageResponse: {
      /** Items */
      items: components['schemas']['AccountOrderSummaryResponse'][]
      /** Page */
      page: number
      /** Page Size */
      page_size: number
      /** Total */
      total: number
    }
    /** StaffOrderResponse */
    StaffOrderResponse: {
      /** Available Actions */
      available_actions: components['schemas']['StaffOrderCommand'][]
      /** Comment */
      comment: string | null
      /**
       * Created At
       * Format: date-time
       */
      created_at: string
      /**
       * Currency
       * @default RUB
       * @constant
       */
      currency: 'RUB'
      /** Customer Name */
      customer_name: string
      /** Email */
      email: string | null
      /**
       * Fulfillment Method
       * @constant
       */
      fulfillment_method: 'PICKUP'
      /** History */
      history: components['schemas']['StaffOrderHistoryResponse'][]
      /** Id */
      id: number
      /** Items */
      items: components['schemas']['StaffOrderItemResponse'][]
      /**
       * Payment Method
       * @constant
       */
      payment_method: 'PAY_ON_PICKUP'
      payment_status: components['schemas']['PaymentStatus']
      /** Phone */
      phone: string
      /**
       * Public Id
       * Format: uuid4
       */
      public_id: string
      /** Reserved Until */
      reserved_until: string | null
      status: components['schemas']['OrderStatus']
      /** Total */
      total: string
      /** Total Quantity */
      total_quantity: number
    }
    /**
     * UserRole
     * @enum {string}
     */
    UserRole: 'CUSTOMER' | 'STAFF' | 'ADMIN'
  }
  responses: never
  parameters: never
  requestBodies: never
  headers: never
  pathItems: never
}
export type $defs = Record<string, never>
export interface operations {
  auth_csrf: {
    parameters: {
      query?: never
      header?: never
      path?: never
      cookie?: never
    }
    requestBody?: never
    responses: {
      /** @description The request could not be accepted */
      '4XX': {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Successful Response */
      204: {
        headers: {
          [name: string]: unknown
        }
        content?: never
      }
      /** @description The browser source or cookies are invalid */
      403: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Request validation failed */
      422: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Internal Server Error */
      500: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
    }
  }
  auth_login: {
    parameters: {
      query?: never
      header?: never
      path?: never
      cookie?: never
    }
    requestBody: {
      content: {
        'application/json': components['schemas']['LoginRequest']
      }
    }
    responses: {
      /** @description The request could not be accepted */
      '4XX': {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Successful Response */
      200: {
        headers: {
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['LoginResponse']
        }
      }
      /** @description Invalid email or password */
      401: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description CSRF protection failed or the account is blocked */
      403: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Request validation failed */
      422: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Too many login attempts; retry after the indicated delay */
      429: {
        headers: {
          /** @description Seconds to wait before retrying login */
          'Retry-After'?: number
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Internal Server Error */
      500: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
    }
  }
  auth_logout: {
    parameters: {
      query?: never
      header?: never
      path?: never
      cookie?: never
    }
    requestBody?: never
    responses: {
      /** @description The request could not be accepted */
      '4XX': {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Successful Response */
      204: {
        headers: {
          [name: string]: unknown
        }
        content?: never
      }
      /** @description CSRF protection failed */
      403: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Request validation failed */
      422: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Internal Server Error */
      500: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
    }
  }
  auth_logout_all: {
    parameters: {
      query?: never
      header?: never
      path?: never
      cookie?: never
    }
    requestBody?: never
    responses: {
      /** @description The request could not be accepted */
      '4XX': {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Successful Response */
      204: {
        headers: {
          [name: string]: unknown
        }
        content?: never
      }
      /** @description The session is absent, revoked or expired */
      401: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description CSRF protection failed or the account is blocked */
      403: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Request validation failed */
      422: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Internal Server Error */
      500: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
    }
  }
  auth_me: {
    parameters: {
      query?: never
      header?: never
      path?: never
      cookie?: never
    }
    requestBody?: never
    responses: {
      /** @description The request could not be accepted */
      '4XX': {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Successful Response */
      200: {
        headers: {
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['CurrentUserResponse']
        }
      }
      /** @description The session is absent, revoked or expired */
      401: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description The account is blocked */
      403: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Request validation failed */
      422: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Internal Server Error */
      500: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
    }
  }
  auth_register: {
    parameters: {
      query?: never
      header?: never
      path?: never
      cookie?: never
    }
    requestBody: {
      content: {
        'application/json': components['schemas']['RegisterRequest']
      }
    }
    responses: {
      /** @description The request could not be accepted */
      '4XX': {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Successful Response */
      204: {
        headers: {
          [name: string]: unknown
        }
        content?: never
      }
      /** @description CSRF protection failed */
      403: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Request validation failed */
      422: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Internal Server Error */
      500: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
    }
  }
  cart_get: {
    parameters: {
      query?: never
      header?: never
      path?: never
      cookie?: never
    }
    requestBody?: never
    responses: {
      /** @description The request could not be accepted */
      '4XX': {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Successful Response */
      200: {
        headers: {
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['CartResponse']
        }
      }
      /** @description The supplied user session is invalid or expired */
      401: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description The account is blocked or session/CSRF protection failed */
      403: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Request validation failed */
      422: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Internal Server Error */
      500: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
    }
  }
  cart_clear: {
    parameters: {
      query?: never
      header?: never
      path?: never
      cookie?: never
    }
    requestBody?: never
    responses: {
      /** @description The request could not be accepted */
      '4XX': {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Successful Response */
      200: {
        headers: {
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['CartResponse']
        }
      }
      /** @description The supplied user session is invalid or expired */
      401: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description The account is blocked or session/CSRF protection failed */
      403: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Request validation failed */
      422: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Internal Server Error */
      500: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
    }
  }
  cart_add_item: {
    parameters: {
      query?: never
      header?: never
      path?: never
      cookie?: never
    }
    requestBody: {
      content: {
        'application/json': components['schemas']['AddCartItemRequest']
      }
    }
    responses: {
      /** @description The request could not be accepted */
      '4XX': {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Successful Response */
      200: {
        headers: {
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['CartResponse']
        }
      }
      /** @description The supplied user session is invalid or expired */
      401: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description The account is blocked or session/CSRF protection failed */
      403: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description SKU_UNAVAILABLE or QUANTITY_CONFLICT; the cart is unchanged */
      409: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Request validation failed */
      422: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Internal Server Error */
      500: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
    }
  }
  cart_remove_item: {
    parameters: {
      query?: never
      header?: never
      path: {
        sku_id: number
      }
      cookie?: never
    }
    requestBody?: never
    responses: {
      /** @description The request could not be accepted */
      '4XX': {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Successful Response */
      200: {
        headers: {
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['CartResponse']
        }
      }
      /** @description The supplied user session is invalid or expired */
      401: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description The account is blocked or session/CSRF protection failed */
      403: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Request validation failed */
      422: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Internal Server Error */
      500: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
    }
  }
  cart_set_quantity: {
    parameters: {
      query?: never
      header?: never
      path: {
        sku_id: number
      }
      cookie?: never
    }
    requestBody: {
      content: {
        'application/json': components['schemas']['SetCartQuantityRequest']
      }
    }
    responses: {
      /** @description The request could not be accepted */
      '4XX': {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Successful Response */
      200: {
        headers: {
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['CartResponse']
        }
      }
      /** @description The supplied user session is invalid or expired */
      401: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description The account is blocked or session/CSRF protection failed */
      403: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description The position is absent from this cart */
      404: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description SKU_UNAVAILABLE or QUANTITY_CONFLICT; the cart is unchanged */
      409: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Request validation failed */
      422: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Internal Server Error */
      500: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
    }
  }
  categories_list: {
    parameters: {
      query?: never
      header?: never
      path?: never
      cookie?: never
    }
    requestBody?: never
    responses: {
      /** @description The request could not be accepted */
      '4XX': {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Successful Response */
      200: {
        headers: {
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['CategoriesResponse']
        }
      }
      /** @description Request validation failed */
      422: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Internal Server Error */
      500: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
    }
  }
  checkout_preview: {
    parameters: {
      query?: never
      header?: never
      path?: never
      cookie?: never
    }
    requestBody?: {
      content: {
        'application/json': components['schemas']['CheckoutPreviewRequest'] | null
      }
    }
    responses: {
      /** @description The request could not be accepted */
      '4XX': {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Successful Response */
      200: {
        headers: {
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['CartResponse']
        }
      }
      /** @description The supplied user session is invalid or expired */
      401: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description The account is blocked or session/CSRF protection failed */
      403: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Request validation failed */
      422: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Internal Server Error */
      500: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
    }
  }
  health_live: {
    parameters: {
      query?: never
      header?: never
      path?: never
      cookie?: never
    }
    requestBody?: never
    responses: {
      /** @description The request could not be accepted */
      '4XX': {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Successful Response */
      200: {
        headers: {
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['HealthResponse']
        }
      }
      /** @description Request validation failed */
      422: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Internal Server Error */
      500: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
    }
  }
  health_ready: {
    parameters: {
      query?: never
      header?: never
      path?: never
      cookie?: never
    }
    requestBody?: never
    responses: {
      /** @description The request could not be accepted */
      '4XX': {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Successful Response */
      200: {
        headers: {
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['HealthResponse']
        }
      }
      /** @description Request validation failed */
      422: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Internal Server Error */
      500: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description The database connection is unavailable */
      503: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
    }
  }
  profile_get: {
    parameters: {
      query?: never
      header?: never
      path?: never
      cookie?: never
    }
    requestBody?: never
    responses: {
      /** @description The request could not be accepted */
      '4XX': {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Successful Response */
      200: {
        headers: {
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['CurrentUserResponse']
        }
      }
      /** @description The session is absent, revoked or expired */
      401: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description The account is blocked */
      403: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Request validation failed */
      422: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Internal Server Error */
      500: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
    }
  }
  profile_update: {
    parameters: {
      query?: never
      header?: never
      path?: never
      cookie?: never
    }
    requestBody: {
      content: {
        'application/json': components['schemas']['ProfileUpdateRequest']
      }
    }
    responses: {
      /** @description The request could not be accepted */
      '4XX': {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Successful Response */
      200: {
        headers: {
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['CurrentUserResponse']
        }
      }
      /** @description The session is absent, revoked or expired */
      401: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description CSRF protection failed or the account is blocked */
      403: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description The requested email is unavailable; the profile is unchanged */
      409: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Request validation failed */
      422: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Internal Server Error */
      500: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
    }
  }
  account_orders_list: {
    parameters: {
      query?: {
        page?: number
        page_size?: number
      }
      header?: never
      path?: never
      cookie?: never
    }
    requestBody?: never
    responses: {
      /** @description The request could not be accepted */
      '4XX': {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Successful Response */
      200: {
        headers: {
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['AccountOrderPageResponse']
        }
      }
      /** @description The session is absent, revoked or expired */
      401: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description The account is blocked or CSRF failed */
      403: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Request validation failed */
      422: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Internal Server Error */
      500: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
    }
  }
  account_order_get: {
    parameters: {
      query?: never
      header?: never
      path: {
        order_id: string
      }
      cookie?: never
    }
    requestBody?: never
    responses: {
      /** @description The request could not be accepted */
      '4XX': {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Successful Response */
      200: {
        headers: {
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['AccountOrderResponse']
        }
      }
      /** @description The session is absent, revoked or expired */
      401: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description The account is blocked or CSRF failed */
      403: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description The order is unavailable to the current account */
      404: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Request validation failed */
      422: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Internal Server Error */
      500: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
    }
  }
  account_order_cancel: {
    parameters: {
      query?: never
      header?: never
      path: {
        order_id: string
      }
      cookie?: never
    }
    requestBody?: {
      content: {
        'application/json': components['schemas']['CancelAccountOrderRequest'] | null
      }
    }
    responses: {
      /** @description The request could not be accepted */
      '4XX': {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Successful Response */
      200: {
        headers: {
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['AccountOrderResponse']
        }
      }
      /** @description The session is absent, revoked or expired */
      401: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description The account is blocked or CSRF failed */
      403: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description The order is unavailable to the current account */
      404: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description The state or reservation deadline prevents cancellation */
      409: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Request validation failed */
      422: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Internal Server Error */
      500: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
    }
  }
  create_order: {
    parameters: {
      query?: never
      header?: never
      path?: never
      cookie?: never
    }
    requestBody: {
      content: {
        'application/json': components['schemas']['CreateOrderRequest']
      }
    }
    responses: {
      /** @description The request could not be accepted */
      '4XX': {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Previously committed order */
      200: {
        headers: {
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['CreateOrderResponse']
        }
      }
      /** @description Successful Response */
      201: {
        headers: {
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['CreateOrderResponse']
        }
      }
      /** @description The account session is expired or revoked */
      401: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description CSRF protection failed or account is blocked */
      403: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description The request key is unavailable to this owner */
      404: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Cart, availability or idempotency conflict */
      409: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Request validation failed */
      422: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Internal Server Error */
      500: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
    }
  }
  get_public_order: {
    parameters: {
      query?: never
      header?: never
      path: {
        public_id: string
      }
      cookie?: never
    }
    requestBody?: never
    responses: {
      /** @description The request could not be accepted */
      '4XX': {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Successful Response */
      200: {
        headers: {
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['PublicOrderResponse']
        }
      }
      /** @description The public order is unavailable */
      404: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Request validation failed */
      422: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description The peer lookup quota is exhausted */
      429: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Internal Server Error */
      500: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
    }
  }
  products_list: {
    parameters: {
      query?: {
        brand?: string | null
        category?: string | null
        country?: string | null
        in_stock?: boolean
        page?: number
        page_size?: number
        price_max?: string | null
        price_min?: string | null
        q?: string
        sort?: components['schemas']['ProductSort']
      }
      header?: never
      path?: never
      cookie?: never
    }
    requestBody?: never
    responses: {
      /** @description The request could not be accepted */
      '4XX': {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Successful Response */
      200: {
        headers: {
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ProductPageResponse']
        }
      }
      /** @description Request validation failed */
      422: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Internal Server Error */
      500: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
    }
  }
  products_detail: {
    parameters: {
      query?: never
      header?: never
      path: {
        slug: string
      }
      cookie?: never
    }
    requestBody?: never
    responses: {
      /** @description The request could not be accepted */
      '4XX': {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Successful Response */
      200: {
        headers: {
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ProductDetailResponse']
        }
      }
      /** @description Request validation failed */
      422: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Internal Server Error */
      500: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
    }
  }
  products_filters: {
    parameters: {
      query?: never
      header?: never
      path?: never
      cookie?: never
    }
    requestBody?: never
    responses: {
      /** @description The request could not be accepted */
      '4XX': {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Successful Response */
      200: {
        headers: {
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ProductFiltersResponse']
        }
      }
      /** @description Request validation failed */
      422: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Internal Server Error */
      500: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
    }
  }
  staff_orders_list: {
    parameters: {
      query?: {
        page?: number
        page_size?: number
        status?: components['schemas']['OrderStatus'] | null
      }
      header?: never
      path?: never
      cookie?: never
    }
    requestBody?: never
    responses: {
      /** @description The request could not be accepted */
      '4XX': {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Successful Response */
      200: {
        headers: {
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['StaffOrderPageResponse']
        }
      }
      /** @description The session is absent, revoked or expired */
      401: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Staff access or CSRF protection failed */
      403: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description The order is unavailable */
      404: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description The state or reservation deadline prevents the command */
      409: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Request validation failed */
      422: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Internal Server Error */
      500: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
    }
  }
  staff_order_get: {
    parameters: {
      query?: never
      header?: never
      path: {
        order_id: string
      }
      cookie?: never
    }
    requestBody?: never
    responses: {
      /** @description The request could not be accepted */
      '4XX': {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Successful Response */
      200: {
        headers: {
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['StaffOrderResponse']
        }
      }
      /** @description The session is absent, revoked or expired */
      401: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Staff access or CSRF protection failed */
      403: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description The order is unavailable */
      404: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description The state or reservation deadline prevents the command */
      409: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Request validation failed */
      422: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Internal Server Error */
      500: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
    }
  }
  staff_order_cancel: {
    parameters: {
      query?: never
      header?: never
      path: {
        order_id: string
      }
      cookie?: never
    }
    requestBody?: {
      content: {
        'application/json': components['schemas']['CancelAccountOrderRequest'] | null
      }
    }
    responses: {
      /** @description The request could not be accepted */
      '4XX': {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Successful Response */
      200: {
        headers: {
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['StaffOrderResponse']
        }
      }
      /** @description The session is absent, revoked or expired */
      401: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Staff access or CSRF protection failed */
      403: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description The order is unavailable */
      404: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description The state or reservation deadline prevents the command */
      409: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Request validation failed */
      422: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Internal Server Error */
      500: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
    }
  }
  staff_order_complete: {
    parameters: {
      query?: never
      header?: never
      path: {
        order_id: string
      }
      cookie?: never
    }
    requestBody?: {
      content: {
        'application/json': components['schemas']['CancelAccountOrderRequest'] | null
      }
    }
    responses: {
      /** @description The request could not be accepted */
      '4XX': {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Successful Response */
      200: {
        headers: {
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['StaffOrderResponse']
        }
      }
      /** @description The session is absent, revoked or expired */
      401: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Staff access or CSRF protection failed */
      403: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description The order is unavailable */
      404: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description The state or reservation deadline prevents the command */
      409: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Request validation failed */
      422: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Internal Server Error */
      500: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
    }
  }
  staff_order_mark_ready: {
    parameters: {
      query?: never
      header?: never
      path: {
        order_id: string
      }
      cookie?: never
    }
    requestBody?: {
      content: {
        'application/json': components['schemas']['CancelAccountOrderRequest'] | null
      }
    }
    responses: {
      /** @description The request could not be accepted */
      '4XX': {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Successful Response */
      200: {
        headers: {
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['StaffOrderResponse']
        }
      }
      /** @description The session is absent, revoked or expired */
      401: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Staff access or CSRF protection failed */
      403: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description The order is unavailable */
      404: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description The state or reservation deadline prevents the command */
      409: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Request validation failed */
      422: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Internal Server Error */
      500: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
    }
  }
  staff_order_start_assembling: {
    parameters: {
      query?: never
      header?: never
      path: {
        order_id: string
      }
      cookie?: never
    }
    requestBody?: {
      content: {
        'application/json': components['schemas']['CancelAccountOrderRequest'] | null
      }
    }
    responses: {
      /** @description The request could not be accepted */
      '4XX': {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Successful Response */
      200: {
        headers: {
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['StaffOrderResponse']
        }
      }
      /** @description The session is absent, revoked or expired */
      401: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Staff access or CSRF protection failed */
      403: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description The order is unavailable */
      404: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description The state or reservation deadline prevents the command */
      409: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Request validation failed */
      422: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Internal Server Error */
      500: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
    }
  }
}
