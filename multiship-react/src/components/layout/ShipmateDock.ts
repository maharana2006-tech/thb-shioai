import { createContext, useContext, type Dispatch, type SetStateAction } from 'react'

/**
 * The right-hand AI dock. One panel at a time sits there: the Shipmate chat,
 * or the guided "Fill with AI" assistant a page opens. The page gives way to
 * whichever is open, the same way for both.
 */
export type DockPanel = 'shipmate' | 'assist' | null

export interface ShipmateDock {
  panel: DockPanel
  setPanel: Dispatch<SetStateAction<DockPanel>>
}

export const ShipmateDockContext = createContext<ShipmateDock | null>(null)

/** Null outside the workspace layout (e.g. in page tests). */
export const useShipmateDock = () => useContext(ShipmateDockContext)
