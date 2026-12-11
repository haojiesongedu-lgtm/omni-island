import type { ReactNode } from 'react'
import type { IconName } from '../icons'

export interface CardPlugin<Context> {
  id: string
  title: string
  icon: IconName
  render: (context: Context, active: boolean) => ReactNode
}

export function defineCards<Context>(...cards: CardPlugin<Context>[]): readonly CardPlugin<Context>[] {
  if (new Set(cards.map(card => card.id)).size !== cards.length) {
    throw new Error('Duplicate card ID')
  }
  return Object.freeze(cards)
}
