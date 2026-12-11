import type { ReactNode } from 'react'
import type { IconName } from '../icons'

export interface CardPlugin<Context, Id extends string = string> {
  id: Id
  title: string
  icon: IconName
  render: (context: Context, active: boolean) => ReactNode
}

export function defineCards<Context, Id extends string = string>(
  ...cards: CardPlugin<Context, Id>[]
): readonly CardPlugin<Context, Id>[] {
  if (new Set(cards.map(card => card.id)).size !== cards.length) {
    throw new Error('Duplicate card ID')
  }
  return Object.freeze(cards)
}
