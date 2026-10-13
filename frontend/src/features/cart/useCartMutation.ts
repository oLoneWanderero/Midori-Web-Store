import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { Cart } from '../../entities/cart/model'
import { cartQueryKey } from '../../entities/cart/model'
import { ApiError } from '../../shared/api'
import { getCartContext, isCurrentCartContext } from '../../shared/api/cart-context'
import type { CartContext } from '../../shared/api/cart-context'

const cartMutationScope = { id: 'cart' } as const

type CartChange<TVariables> = { variables: TVariables; context: CartContext }

export function useCartMutation<TVariables = void>(
  mutationFn: (variables: TVariables, signal: AbortSignal) => Promise<Cart>,
) {
  const queryClient = useQueryClient()

  function requireCurrent(context: CartContext) {
    if (!isCurrentCartContext(queryClient, context))
      throw new ApiError('SESSION_CHANGED', 'Сеанс изменился. Проверьте текущую корзину.')
  }

  const mutation = useMutation({
    mutationFn: async ({ variables, context }: CartChange<TVariables>) => {
      requireCurrent(context)
      await queryClient.cancelQueries({ queryKey: cartQueryKey })
      requireCurrent(context)
      try {
        const cart = await mutationFn(variables, context.controller.signal)
        requireCurrent(context)
        return cart
      } catch (error) {
        requireCurrent(context)
        throw error
      }
    },
    scope: cartMutationScope,
    retry: false,
    onSuccess: async (cart, { context }) => {
      requireCurrent(context)
      await queryClient.cancelQueries({ queryKey: cartQueryKey })
      requireCurrent(context)
      queryClient.setQueryData(cartQueryKey, cart)
    },
    onError: (_error, { context }) => {
      if (isCurrentCartContext(queryClient, context))
        void queryClient.invalidateQueries({ queryKey: cartQueryKey })
    },
  })

  // Capture the owner when the user acts, before the shared queue can pause the request.
  return {
    ...mutation,
    variables: mutation.variables?.variables,
    mutate: (variables: TVariables) =>
      mutation.mutate({ variables, context: getCartContext(queryClient) }),
    mutateAsync: (variables: TVariables) =>
      mutation.mutateAsync({ variables, context: getCartContext(queryClient) }),
  }
}
