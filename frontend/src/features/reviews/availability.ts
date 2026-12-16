import { createContext, useContext } from 'react'

export const ReviewAvailability = createContext(false)
export const useReviewUnavailable = () => useContext(ReviewAvailability)
