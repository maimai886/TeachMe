import type { TeachMeApi } from '../shared/types'

declare global {
  interface Window {
    teachme: TeachMeApi
  }
}

export {}
