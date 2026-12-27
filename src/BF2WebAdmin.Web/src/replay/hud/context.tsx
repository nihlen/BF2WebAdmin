import { createContext, useContext } from 'react'
import { type HudState, useHud } from '../hud-store'
import type { ReplayScene } from '../scene'

/** The engine the HUD's parts talk to; React only reads its store */
export const SceneContext = createContext<ReplayScene | null>(null)

export function useScene() {
  const scene = useContext(SceneContext)
  if (!scene) throw new Error('The HUD needs a scene')
  // A recording that grows has another replay and match then: whoever reads them draws again
  useHud(scene.hud, (s) => s.version)
  return scene
}

export const useHudState = <T,>(select: (state: HudState) => T) => useHud(useScene().hud, select)
