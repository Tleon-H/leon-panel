import { onUnmounted, watch, type Ref } from 'vue'

export interface LiquidRect {
  left: number
  top: number
  width: number
  height: number
}

export interface LiquidDampState {
  hovering: boolean
  targetX: number
  targetY: number
  currentX: number
  currentY: number
  enterX: number
  enterY: number
  intensity: number
}

interface TrackedLiquidElement extends LiquidDampState {
  el: HTMLElement
  rect: LiquidRect
  rectUpdatedAt: number
  wavePhase: 'a' | 'b'
}

const DEFAULT_REST_X = 0.5
const DEFAULT_REST_Y = 0.5
const DEFAULT_RIM_ANGLE_DEG = 135
const COORD_DAMP_RATE = 16
const INTENSITY_RISE_RATE = 14
const INTENSITY_FALL_RATE = 9
const SETTLE_EPSILON = 0.003
const RECT_REFRESH_INTERVAL_MS = 90

const activeStates = new Set<TrackedLiquidElement>()
let rafId: number | null = null
let lastFrameTime = 0

export function clampNormalized(value: number): number {
  if (!Number.isFinite(value))
    return 0.5
  return Math.max(0, Math.min(1, value))
}

export function computeLiquidTargetFromRect(
  clientX: number,
  clientY: number,
  rect: LiquidRect,
): { x: number; y: number } {
  const width = Math.max(1, rect.width)
  const height = Math.max(1, rect.height)
  return {
    x: clampNormalized((clientX - rect.left) / width),
    y: clampNormalized((clientY - rect.top) / height),
  }
}

export function computeLiquidAngleDeg(x: number, y: number): number {
  const dx = clampNormalized(x) - 0.5
  const dy = clampNormalized(y) - 0.5
  if (Math.hypot(dx, dy) < 0.01)
    return DEFAULT_RIM_ANGLE_DEG
  const deg = (Math.atan2(dx, -dy) * 180) / Math.PI + 180
  return Number((((deg % 360) + 360) % 360).toFixed(1))
}

export function stepLiquidDamping(state: LiquidDampState, dtSeconds: number): boolean {
  const dt = Math.max(0.001, Math.min(0.05, Number.isFinite(dtSeconds) ? dtSeconds : 0.016))
  const coordAlpha = 1 - Math.exp(-dt * COORD_DAMP_RATE)
  const targetIntensity = state.hovering ? 1 : 0
  const intensityRate = state.hovering ? INTENSITY_RISE_RATE : INTENSITY_FALL_RATE
  const intensityAlpha = 1 - Math.exp(-dt * intensityRate)

  state.currentX += (state.targetX - state.currentX) * coordAlpha
  state.currentY += (state.targetY - state.currentY) * coordAlpha
  state.intensity += (targetIntensity - state.intensity) * intensityAlpha

  if (Math.abs(state.targetX - state.currentX) < SETTLE_EPSILON)
    state.currentX = state.targetX
  if (Math.abs(state.targetY - state.currentY) < SETTLE_EPSILON)
    state.currentY = state.targetY
  if (Math.abs(targetIntensity - state.intensity) < SETTLE_EPSILON)
    state.intensity = targetIntensity

  return (
    state.hovering
    || state.intensity > 0
    || Math.abs(DEFAULT_REST_X - state.currentX) > 0
    || Math.abs(DEFAULT_REST_Y - state.currentY) > 0
  )
}

export function formatLiquidCssVars(state: LiquidDampState): Record<string, string> {
  const x = clampNormalized(state.currentX)
  const y = clampNormalized(state.currentY)
  const ex = clampNormalized(state.enterX)
  const ey = clampNormalized(state.enterY)
  const intensity = clampNormalized(state.intensity)
  const lensShiftX = ((x - 0.5) * 18).toFixed(2)
  const lensShiftY = ((y - 0.5) * 14).toFixed(2)

  return {
    '--lp-mx': `${(x * 100).toFixed(2)}%`,
    '--lp-my': `${(y * 100).toFixed(2)}%`,
    '--lp-cx': `${((1 - x) * 100).toFixed(2)}%`,
    '--lp-cy': `${((1 - y) * 100).toFixed(2)}%`,
    '--lp-enter-x': `${(ex * 100).toFixed(2)}%`,
    '--lp-enter-y': `${(ey * 100).toFixed(2)}%`,
    '--lp-lens-x': `${lensShiftX}px`,
    '--lp-lens-y': `${lensShiftY}px`,
    '--lp-angle': `${computeLiquidAngleDeg(x, y)}deg`,
    '--lp-intensity': intensity.toFixed(3),
  }
}

export function isFineHoverPointer(
  event?: Pick<PointerEvent, 'pointerType'> | null,
  win?: Pick<Window, 'matchMedia'> | null,
): boolean {
  if (event?.pointerType === 'touch')
    return false
  const targetWin = win ?? (typeof window !== 'undefined' ? window : undefined)
  if (targetWin && typeof targetWin.matchMedia === 'function')
    return targetWin.matchMedia('(hover: hover) and (pointer: fine)').matches
  return !event?.pointerType || event.pointerType === 'mouse' || event.pointerType === 'pen'
}

export function isLiquidHoverEnabled(
  doc?: Pick<Document, 'documentElement'> | null,
  win?: Pick<Window, 'matchMedia'> | null,
): boolean {
  const targetDoc = doc ?? (typeof document !== 'undefined' ? document : undefined)
  const root = targetDoc?.documentElement
  if (root?.getAttribute('data-leon-surface-kind') !== 'liquid-glass')
    return false
  if (root?.getAttribute('data-leon-reduce-motion') === 'true')
    return false
  const targetWin = win ?? (typeof window !== 'undefined' ? window : undefined)
  if (targetWin && typeof targetWin.matchMedia === 'function') {
    if (targetWin.matchMedia('(prefers-reduced-motion: reduce)').matches)
      return false
  }
  return true
}

function applyLiquidCssVars(el: HTMLElement, state: LiquidDampState): void {
  const vars = formatLiquidCssVars(state)
  for (const [key, value] of Object.entries(vars))
    el.style.setProperty(key, value)
}

function clearLiquidCssVars(el: HTMLElement): void {
  el.classList.remove('lp-liquid-active')
  el.removeAttribute('data-lp-wave')
  for (const prop of [
    '--lp-mx',
    '--lp-my',
    '--lp-cx',
    '--lp-cy',
    '--lp-enter-x',
    '--lp-enter-y',
    '--lp-lens-x',
    '--lp-lens-y',
    '--lp-angle',
    '--lp-intensity',
  ]) {
    el.style.removeProperty(prop)
  }
}

function stopRafIfIdle(): void {
  if (activeStates.size === 0 && rafId !== null && typeof cancelAnimationFrame === 'function') {
    cancelAnimationFrame(rafId)
    rafId = null
    lastFrameTime = 0
  }
}

function runLiquidFrame(timestamp: number): void {
  rafId = null
  const dtSeconds = lastFrameTime > 0 ? (timestamp - lastFrameTime) / 1000 : 0.016
  lastFrameTime = timestamp

  const pendingStates = Array.from(activeStates)
  // Batch bounding-rect reads before any style writes to avoid layout thrash.
  for (const state of pendingStates) {
    if (state.hovering && timestamp - state.rectUpdatedAt > RECT_REFRESH_INTERVAL_MS) {
      state.rect = state.el.getBoundingClientRect()
      state.rectUpdatedAt = timestamp
    }
  }

  for (const state of pendingStates) {
    if (!state.el.isConnected || !isLiquidHoverEnabled()) {
      clearLiquidCssVars(state.el)
      activeStates.delete(state)
      continue
    }

    const keepRunning = stepLiquidDamping(state, dtSeconds)
    if (keepRunning) {
      applyLiquidCssVars(state.el, state)
    }
    else {
      clearLiquidCssVars(state.el)
      activeStates.delete(state)
    }
  }

  if (activeStates.size > 0 && typeof requestAnimationFrame === 'function')
    rafId = requestAnimationFrame(runLiquidFrame)
  else
    lastFrameTime = 0
}

function ensureRafRunning(): void {
  if (rafId !== null || typeof requestAnimationFrame !== 'function')
    return
  lastFrameTime = 0
  rafId = requestAnimationFrame(runLiquidFrame)
}

export function bindLiquidGlassHover(el: HTMLElement): () => void {
  const state: TrackedLiquidElement = {
    el,
    rect: { left: 0, top: 0, width: 1, height: 1 },
    rectUpdatedAt: 0,
    hovering: false,
    targetX: DEFAULT_REST_X,
    targetY: DEFAULT_REST_Y,
    currentX: DEFAULT_REST_X,
    currentY: DEFAULT_REST_Y,
    enterX: DEFAULT_REST_X,
    enterY: DEFAULT_REST_Y,
    intensity: 0,
    wavePhase: 'a',
  }

  const isDisabledCard = () =>
    Boolean(el.closest('.leon-edit-card-shell')) || el.classList.contains('leon-card-custom-bg')

  const handlePointerEnter = (event: PointerEvent) => {
    if (!isLiquidHoverEnabled() || !isFineHoverPointer(event) || isDisabledCard())
      return
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now()
    state.rect = el.getBoundingClientRect()
    state.rectUpdatedAt = now
    const target = computeLiquidTargetFromRect(event.clientX, event.clientY, state.rect)
    state.enterX = target.x
    state.enterY = target.y
    state.targetX = target.x
    state.targetY = target.y
    if (state.intensity < 0.02) {
      state.currentX = target.x
      state.currentY = target.y
    }
    state.hovering = true
    state.wavePhase = state.wavePhase === 'a' ? 'b' : 'a'
    el.classList.add('lp-liquid-active')
    el.setAttribute('data-lp-wave', state.wavePhase)
    applyLiquidCssVars(el, state)
    activeStates.add(state)
    ensureRafRunning()
  }

  const handlePointerMove = (event: PointerEvent) => {
    if (!isLiquidHoverEnabled() || !isFineHoverPointer(event) || isDisabledCard())
      return
    if (!state.hovering) {
      handlePointerEnter(event)
      return
    }
    const target = computeLiquidTargetFromRect(event.clientX, event.clientY, state.rect)
    state.targetX = target.x
    state.targetY = target.y
    activeStates.add(state)
    ensureRafRunning()
  }

  const handlePointerLeave = () => {
    if (!state.hovering && !activeStates.has(state))
      return
    state.hovering = false
    state.targetX = DEFAULT_REST_X
    state.targetY = DEFAULT_REST_Y
    activeStates.add(state)
    ensureRafRunning()
  }

  el.addEventListener('pointerenter', handlePointerEnter)
  el.addEventListener('pointermove', handlePointerMove, { passive: true })
  el.addEventListener('pointerleave', handlePointerLeave)
  el.addEventListener('pointercancel', handlePointerLeave)

  return () => {
    el.removeEventListener('pointerenter', handlePointerEnter)
    el.removeEventListener('pointermove', handlePointerMove)
    el.removeEventListener('pointerleave', handlePointerLeave)
    el.removeEventListener('pointercancel', handlePointerLeave)
    activeStates.delete(state)
    clearLiquidCssVars(el)
    stopRafIfIdle()
  }
}

export function useLiquidGlassHover(targetRef: Ref<HTMLElement | null | undefined>): void {
  let activeDispose: (() => void) | null = null

  const stopWatch = watch(
    targetRef,
    (el) => {
      activeDispose?.()
      activeDispose = el ? bindLiquidGlassHover(el) : null
    },
    { immediate: true, flush: 'post' },
  )

  onUnmounted(() => {
    stopWatch()
    activeDispose?.()
    activeDispose = null
  })
}
