import { nextTick } from 'vue'
import { PointerTrail, Spring } from '@/utils/panel/clearMotion'

const cardSelector = '.leon-card-region .leon-card-item:not(.sortable-fallback)'
const controlSelector = '.leon-home-header .search-container, .leon-floating-dock .leon-control-btn'
const gridSelector = '.icon-info-box, .icon-small-box'

export interface CardDragEvent {
  item: HTMLElement
  from: HTMLElement
  to: HTMLElement
  newIndex?: number
}

// Sortable 1.15 exposes get(grid) and a dragover/drop event listener.
// Reuse the active grid's own permission, direction and insertion rules.
export interface GridSortable {
  el: HTMLElement
  nativeDraggable?: boolean
  handleEvent?: EventListener
}

function surface(target: EventTarget | null) {
  if (!(target instanceof Element) || target.closest('.leon-card-edit-ctl, :disabled, [inert]'))
    return
  return target.closest<HTMLElement>(`${cardSelector}, ${controlSelector}`) ?? undefined
}

function scaleOf(node: HTMLElement, rect: DOMRect) {
  const style = getComputedStyle(node)
  return {
    x: rect.width / parseFloat(style.width) || 1,
    y: rect.height / parseFloat(style.height) || 1,
  }
}

class Feedback {
  el: HTMLElement
  card: boolean
  search: boolean
  x = new Spring(0.392)
  y = new Spring(0.392)
  press = new Spring(0.305)
  lift = new Spring(0.35)
  tilt = new Spring(0.34)
  glow = new Spring(0.32)
  focus = new Spring(0.32)
  springs = [this.x, this.y, this.press, this.lift, this.tilt, this.glow, this.focus]
  scale = { x: 1, y: 1 }
  u = 0.5
  v = 0.5

  constructor(el: HTMLElement) {
    this.el = el
    this.card = el.classList.contains('leon-card-item')
    this.search = el.classList.contains('search-container')
  }

  at(x: number, y: number, box: DOMRect) {
    this.u = Math.min(1, Math.max(0, (x - box.left - this.x.value) / box.width))
    this.v = Math.min(1, Math.max(0, (y - box.top - this.y.value) / box.height))
  }

  clear() {
    this.el.removeAttribute('data-clear-motion')
    for (const key of ['pose', 'offset', 'origin', 'hot', 'light', 'rim', 'shadow', 'height'])
      this.el.style.removeProperty(`--motion-${key}`)
  }

  paint(reduced: boolean) {
    if (reduced) {
      for (const spring of this.springs)
        spring.snap()
    }
    const press = this.press.value
    const lift = this.lift.value
    const focus = this.focus.value
    const hot = Math.max(this.glow.value, 0.32 * focus)
    const moving = this.x.value || this.y.value
    if (!hot && !press && !lift && !moving && !focus && !this.tilt.value) {
      this.clear()
      return
    }
    const { style } = this.el
    const offset = moving ? `translate3d(${this.x.value / this.scale.x}px,${this.y.value / this.scale.y}px,0)` : ''
    let pose = offset
    if (this.card && (lift || press)) {
      const rx = (0.5 - this.v) * (4.8 * press + 3.2 * lift)
      const ry = (this.u - 0.5) * (4.2 * press + 3.6 * lift)
      pose += ` perspective(750px) rotateX(${rx}deg) rotateY(${ry}deg) rotateZ(${this.tilt.value - 1.25 * lift}deg) scale(${1 + 0.077 * lift - 0.041 * press})`
    }
    else if (!this.card && (focus || press)) {
      pose = `scale(${1 + 0.014 * focus - press * (this.search ? 0.015 : 0.104)})`
    }
    this.el.dataset.clearMotion = lift ? 'lift' : press ? 'press' : moving ? 'move' : 'light'
    style.setProperty('--motion-offset', offset || 'none')
    style.setProperty('--motion-pose', reduced ? 'none' : (pose || 'none'))
    style.setProperty('--motion-origin', this.card ? `${this.u * 100}% ${this.v * 100}%` : 'center')
    style.setProperty('--motion-hot', String(hot))
    const x = `calc(${this.u * 100}% + ${13 * this.tilt.value}px)`
    style.setProperty('--motion-light', `${x} ${this.v * 100}%`)
    style.setProperty('--motion-rim', `${x} ${this.v < 0.64 ? '0%' : '100%'}`)
    style.setProperty('--motion-height', String(reduced ? 0 : Math.max(0, lift)))
    if (lift && !reduced)
      style.setProperty('--motion-shadow', `0 ${4 + 15 * lift}px ${12 + 21 * lift}px rgba(0,13,38,${0.19 + 0.23 * lift}), 0 ${1 + 4 * lift}px ${4 + 6 * lift}px #000d232f`)
    else
      style.removeProperty('--motion-shadow')
  }
}

interface Gesture {
  feedback: Feedback
  pointer: number
  x: number
  y: number
  startX: number
  startY: number
  grabX: number
  grabY: number
  trail: PointerTrail
  source: HTMLElement
  after: ChildNode | null
  sortable?: GridSortable
  chosen?: boolean
  copy?: HTMLElement
  base?: DOMRect
  released?: number
  cancelled?: boolean
}

// Only active surfaces participate in the frame clock. The outer grid items
// stay put for hit testing, focus and Sortable's geometry calculations.
export function createClearMotion(root: HTMLElement, reduced: () => boolean, cancelCardPress: () => void) {
  const surfaces = new Map<HTMLElement, Feedback>()
  let frame = 0
  let last = 0
  let hand: Gesture | undefined
  let hover: Feedback | undefined
  let key: Feedback | undefined
  let edgeRetry = 0
  let before = new Map<HTMLElement, DOMRect>()
  let disposed = false

  function get(el: HTMLElement) {
    let state = surfaces.get(el)
    if (!state) {
      state = new Feedback(el)
      surfaces.set(el, state)
    }
    return state
  }

  function tick(now: number) {
    frame = 0
    const dt = Math.max(0, (now - last) / 1000)
    last = now
    for (const [el, state] of surfaces) {
      if (!el.isConnected) {
        surfaces.delete(el)
        continue
      }
      let active = false
      for (const spring of state.springs)
        active = spring.step(dt) || active
      state.paint(reduced())
      // An input event can run after this frame's timestamp. A first step
      // of zero seconds still has a pending focus/hover target.
      if (!active && !el.hasAttribute('data-clear-motion') && state !== hand?.feedback)
        surfaces.delete(el)
      if (active && !reduced() && !frame)
        frame = requestAnimationFrame(tick)
    }
  }

  function wake(state?: Feedback) {
    state?.paint(reduced())
    if (!frame) {
      last = performance.now()
      frame = requestAnimationFrame(tick)
    }
  }

  function endPress(state: Feedback) {
    state.press.target = state.lift.target = state.tilt.target = state.glow.target = 0
    state.x.target = state.y.target = 0
    wake(state)
  }

  function unhover() {
    if (hover) {
      hover.glow.target = 0
      hover = undefined
      wake()
    }
  }

  function press(state: Feedback) {
    for (const spring of state.springs)
      spring.damping = 1
    state.press.snap(Math.max(state.press.value, state.card ? 0.45 : 0.55))
    state.glow.snap(0.82)
    state.press.target = state.glow.target = 1
    state.tilt.target = 0
    wake(state)
  }

  function down(event: PointerEvent) {
    if (!event.isPrimary || event.button !== 0 || hand)
      return
    const el = surface(event.target)
    if (!el)
      return
    unhover()
    const state = get(el)
    const box = el.getBoundingClientRect()
    const { clientX: x, clientY: y, timeStamp } = event
    state.scale = scaleOf(el, box)
    state.at(x, y, box)
    // Grab the current presentation, even halfway through the previous drop.
    state.x.snap(state.x.value)
    state.y.snap(state.y.value)
    hand = {
      feedback: state,
      pointer: event.pointerId,
      x,
      y,
      startX: x,
      startY: y,
      grabX: x - box.left - state.x.value,
      grabY: y - box.top - state.y.value,
      trail: new PointerTrail(),
      source: el,
      after: el.nextSibling,
    }
    hand.trail.add(x, y, timeStamp)
    press(state)
  }

  function track(sortable: GridSortable, item: HTMLElement) {
    if (hand?.source === item && hand.feedback.card)
      hand.sortable = sortable
  }

  function choose(item: HTMLElement) {
    if (!hand || hand.source !== item)
      return
    hand.chosen = true
    // The long press can lift in place. In edit mode a tap still edits.
    if (!item.classList.contains('leon-edit-card-shell'))
      lift(hand.feedback)
  }

  function lift(state: Feedback) {
    state.lift.target = 1
    state.press.target = 0
    wake(state)
  }

  // A fallback copy can be inside a transformed/zoomed ancestor. Calibrate
  // its own viewport origin and scales instead of adding to Sortable's delta.
  function position(gesture: Gesture, measure = false) {
    const { copy, feedback } = gesture
    if (!copy)
      return
    if (measure || !gesture.base) {
      copy.style.removeProperty('--motion-drag')
      gesture.base = copy.getBoundingClientRect()
      feedback.scale = scaleOf(copy, gesture.base)
    }
    const x = (gesture.x - gesture.grabX - gesture.base.left) / feedback.scale.x
    const y = (gesture.y - gesture.grabY - gesture.base.top) / feedback.scale.y
    copy.style.setProperty('--motion-drag', `translate3d(${x}px,${y}px,0)`)
  }

  function cancelEdgeRetry() {
    window.clearTimeout(edgeRetry)
    edgeRetry = 0
  }

  // Fallback begins on the next task and hit-tests every 50 ms. Give
  // Sortable the real first and final points even for a one-move gesture.
  function hit(gesture: Gesture, phase: 'start' | 'move' | 'release' | 'retry', expected?: Element) {
    const { x, copy, sortable, source } = gesture
    let y = gesture.y
    let target = document.elementFromPoint(x, y)
    let grid = target?.closest<HTMLElement>(gridSelector)
    let edgeCard: Element | null = null
    if (!grid && phase !== 'release' && copy && sortable && source.parentElement === sortable.el) {
      // A lifted card can still cover a large part of the first/last row
      // when the finger arcs through its margin. Only extend that grid:
      // never override another group, a button or a menu under the pointer.
      if (!target?.closest('.leon-card-region') || target.closest('button, a, input, [role="dialog"], .leon-group-drag-handle'))
        return
      const bounds = sortable.el.getBoundingClientRect()
      if (x < bounds.left || x >= bounds.right || (y >= bounds.top && y < bounds.bottom))
        return
      const card = copy.getBoundingClientRect()
      const overlap = Math.min(bounds.bottom, card.bottom) - Math.max(bounds.top, card.top)
      if (overlap < card.height / 4)
        return
      y = y < bounds.top ? bounds.top + overlap / 2 : bounds.bottom - overlap / 2
      target = document.elementFromPoint(x, y)
      edgeCard = target?.closest('.leon-card-item') ?? null
      if (target?.closest(gridSelector) !== sortable.el || !edgeCard || (expected && edgeCard !== expected))
        return
      grid = sortable.el
    }
    else if (phase === 'move' || phase === 'retry') {
      return
    }
    if (!grid || !root.contains(grid) || !grid.closest('.leon-card-region'))
      return
    const api = sortable?.constructor as { get?: (el: HTMLElement) => GridSortable } | undefined
    const next = source.nextSibling
    api?.get?.(grid)?.handleEvent?.({
      type: 'dragover', clientX: x, clientY: y, target, rootEl: grid,
    } as unknown as Event)
    // Sortable 1.15 ignores new swaps for 30 ms. Outside the grid its own
    // fallback loop cannot retry a missed hit. Recheck that same neighbour
    // just once while stationary. Never discover a new edge slot on release.
    if (edgeCard && !expected && !gesture.released && next === source.nextSibling) {
      const neighbour = edgeCard
      edgeRetry = window.setTimeout(() => {
        edgeRetry = 0
        if (hand === gesture && !gesture.released)
          hit(gesture, 'retry', neighbour)
      }, 32)
    }
  }

  function start({ item, from }: Pick<CardDragEvent, 'item' | 'from'>) {
    const copy = from.querySelector<HTMLElement>(':scope > .sortable-fallback')
    if (!hand || item !== hand.source || !copy)
      return
    const state = hand.feedback
    hand.copy = copy
    const style = getComputedStyle(item)
    copy.style.width = style.width
    copy.style.height = style.height
    state.clear()
    surfaces.delete(item)
    state.el = copy
    surfaces.set(copy, state)
    state.x.snap(0)
    state.y.snap(0)
    root.setAttribute('data-clear-drag', '')
    position(hand)
    lift(state)
    hit(hand, 'start')
  }

  function move(event: PointerEvent) {
    if (!event.isPrimary)
      return
    const { clientX: x, clientY: y } = event
    if (!hand) {
      if (event.pointerType === 'touch' || event.buttons)
        return
      const el = root.contains(event.target as Node) && surface(event.target)
      if (el !== hover?.el)
        unhover()
      if (!el || reduced() || (el.matches(cardSelector) && document.documentElement.dataset.leonHoverFx !== 'none'))
        return
      hover = get(el)
      hover.at(x, y, el.getBoundingClientRect())
      hover.glow.target = 0.6
      wake()
      return
    }
    if (event.pointerId !== hand.pointer)
      return
    cancelEdgeRetry()
    hand.x = x
    hand.y = y
    hand.trail.add(x, y, event.timeStamp)
    const state = hand.feedback
    if (hand.copy) {
      // Sortable's fallback scroll plugin cannot measure a point outside
      // the viewport. A cancelled drag never changes the saved order.
      if (x < 0 || y < 0 || x >= window.innerWidth || y >= window.innerHeight) {
        abort()
        return
      }
      position(hand)
      hit(hand, 'move')
      const speed = hand.trail.speed(event.timeStamp)
      state.tilt.target = Math.min(2.45, Math.max(-2.45, speed.x * 0.0035))
      wake()
    }
    else if (!hand.chosen && Math.max(Math.abs(x - hand.startX), Math.abs(y - hand.startY)) >= 8) {
      endPress(state)
    }
  }

  function snapshot(grids: Set<HTMLElement | null>) {
    const slots = new Map<HTMLElement, DOMRect>()
    if (!reduced()) {
      for (const grid of grids) {
        grid?.querySelectorAll<HTMLElement>(':scope > .leon-card-item:not(.sortable-fallback, .leon-drag-ghost)').forEach((el) => {
          if (el === hand?.source)
            return
          const box = el.getBoundingClientRect()
          if (box.bottom > -100 && box.top < window.innerHeight + 100)
            slots.set(el, box)
        })
      }
    }
    return slots
  }

  function capture({ dragged, to }: { dragged: HTMLElement; to: HTMLElement }) {
    if (hand?.copy)
      before = snapshot(new Set([dragged.parentElement, to]))
  }

  function shift(slots = before) {
    const changes: Feedback[] = []
    for (const [el, prev] of slots) {
      if (!el.isConnected)
        continue
      const box = el.getBoundingClientRect()
      if (box.left === prev.left && box.top === prev.top)
        continue
      const state = get(el)
      state.scale = scaleOf(el, box)
      state.x.value += prev.left - box.left
      state.y.value += prev.top - box.top
      state.x.damping = state.y.damping = 1
      changes.push(state)
    }
    slots.clear()
    changes.forEach(wake)
  }

  function unchoose({ from, to }: CardDragEvent) {
    // VueDraggable temporarily restores old DOM order in its update callback.
    // Read the last visible slots before that reset so the delta applies once.
    if (hand?.copy && !hand.cancelled)
      before = snapshot(new Set([from, to]))
  }

  function end({ to, newIndex }: CardDragEvent) {
    cancelEdgeRetry()
    const gesture = hand
    if (!gesture?.copy)
      return
    const { feedback: state, copy } = gesture
    const slots = before
    before = new Map()
    surfaces.delete(copy)
    hand = undefined
    root.removeAttribute('data-clear-drag')
    const speed = gesture.cancelled ? { x: 0, y: 0 } : gesture.trail.speed(gesture.released ?? performance.now())
    // Vue restores the DOM and may mount a different card layout across groups.
    nextTick(() => {
      const item = newIndex === undefined ? gesture.source : to.children[newIndex]
      if (disposed || !item?.isConnected || !(item instanceof HTMLElement) || !item.matches(cardSelector))
        return
      shift(slots)
      state.el = item
      surfaces.set(item, state)
      const rect = item.getBoundingClientRect()
      state.scale = scaleOf(item, rect)
      state.x.value = gesture.x - state.u * rect.width - rect.left
      state.y.value = gesture.y - state.v * rect.height - rect.top
      state.x.velocity = speed.x
      state.y.velocity = speed.y
      if (Math.hypot(speed.x, speed.y) > 36)
        state.x.damping = state.y.damping = state.lift.damping = state.tilt.damping = 0.81
      endPress(state)
    })
  }

  function up(event: PointerEvent) {
    if (!hand || event.pointerId !== hand.pointer)
      return
    cancelEdgeRetry()
    if (hand.copy) {
      hand.released = event.timeStamp
      if (event.clientX !== hand.x || event.clientY !== hand.y)
        move(event)
      if (hand)
        hit(hand, 'release')
      return // Sortable's end owns the final DOM and release velocity.
    }
    endPress(hand.feedback)
    hand = undefined
  }

  function abort(event?: PointerEvent) {
    if (!hand || (event && hand.pointer !== event.pointerId))
      return
    cancelEdgeRetry()
    const { source, after, copy, feedback, sortable } = hand
    // An early drop can skip choose/start entirely. The browser may still
    // click on release, even after Escape has removed the edit controls.
    if (feedback.card)
      cancelCardPress()
    if (copy && sortable?.el) {
      hand.cancelled = true
      before = snapshot(new Set([source.parentElement, sortable.el]))
      sortable.el.insertBefore(source, after?.parentNode === sortable.el ? after : null)
      root.removeAttribute('data-clear-drag')
    }
    // End the existing gesture in its original slot, before touchcancel
    // can commit an intermediate cross-group move. Preserve earlier drafts.
    sortable?.handleEvent?.(new Event('drop'))
    if (hand) {
      hand = undefined
      before.clear()
      endPress(feedback)
    }
  }

  function keydown(event: KeyboardEvent) {
    if (event.key === 'Escape' && !event.isComposing && hand?.copy && root.querySelector('.komari-anchor.is-morphing')) {
      abort()
      event.preventDefault()
      return
    }
    if (event.key === 'Escape' && !event.isComposing && !document.querySelector('dialog[open], .n-modal'))
      abort()
    if (event.repeat || event.isComposing || hand || key || !['Enter', ' '].includes(event.key) || !root.contains(event.target as Node))
      return
    const el = surface(event.target)
    if (!el || (event.key === ' ' && el.matches(cardSelector)) || event.target instanceof HTMLInputElement)
      return
    key = get(el)
    key.u = key.v = 0.5
    press(key)
  }

  function keyup() {
    if (key)
      endPress(key)
    key = undefined
  }

  function focus(event: FocusEvent) {
    const el = surface(event.target)
    if (!el || !(event.target instanceof HTMLInputElement) || !el.classList.contains('search-container'))
      return
    const state = get(el)
    state.focus.target = Number(event.type === 'focusin')
    wake()
  }

  function blur() {
    abort()
    unhover()
    keyup()
  }

  function scroll() {
    cancelEdgeRetry()
    unhover()
    if (hand?.copy)
      position(hand, true)
  }

  root.addEventListener('pointerdown', down, true)
  root.addEventListener('pointerleave', unhover)
  root.addEventListener('focusin', focus, true)
  root.addEventListener('focusout', focus, true)
  window.addEventListener('keydown', keydown, true)
  root.addEventListener('scroll', scroll, true)
  window.addEventListener('pointermove', move, true)
  window.addEventListener('pointerup', up, true)
  window.addEventListener('pointercancel', abort, true)
  window.addEventListener('keyup', keyup, true)
  window.addEventListener('blur', blur)
  window.addEventListener('resize', scroll)
  return {
    track,
    choose,
    start,
    capture,
    shift,
    unchoose,
    end,
    wake,
    abort,
    dispose() {
      disposed = true
      blur()
      cancelAnimationFrame(frame)
      surfaces.forEach(state => state.clear())
      root.removeEventListener('pointerdown', down, true)
      root.removeEventListener('pointerleave', unhover)
      root.removeEventListener('focusin', focus, true)
      root.removeEventListener('focusout', focus, true)
      window.removeEventListener('keydown', keydown, true)
      root.removeEventListener('scroll', scroll, true)
      window.removeEventListener('pointermove', move, true)
      window.removeEventListener('pointerup', up, true)
      window.removeEventListener('pointercancel', abort, true)
      window.removeEventListener('keyup', keyup, true)
      window.removeEventListener('blur', blur)
      window.removeEventListener('resize', scroll)
    },
  }
}
