import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { Cart } from '../../entities/cart/model'
import { cartQueryKey } from '../../entities/cart/model'

const cartMutationScope = { id: 'cart' } as const

export function useCartMutation<TVariables>(mutationFn: (variables: TVariables) => Promise<Cart>) {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn,
    scope: cartMutationScope,
    onMutate: async () => {
      await queryClient.cancelQueries({ queryKey: cartQueryKey })
    },
    onSuccess: (cart) => queryClient.setQueryData(cartQueryKey, cart),
    onError: () => {
      void queryClient.invalidateQueries({ queryKey: cartQueryKey })
    },
  })
}
