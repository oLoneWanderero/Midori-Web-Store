export const checkoutAttemptStorageKey = 'midori.checkout.order-attempt.v1'

export function clearCheckoutAttemptStorage(storage?: Storage) {
  try {
    const target = storage ?? window.sessionStorage
    target.removeItem(checkoutAttemptStorageKey)
  } catch {
    /* storage is unavailable */
  }
}
