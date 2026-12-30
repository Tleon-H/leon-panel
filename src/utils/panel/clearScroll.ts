// Sample only consecutive frames with actual scrolling. Sparse wheel events,
// idle tabs and a single expensive frame must not change the material.
export function observeGlassScroll(scroll: HTMLElement) {
  let frame = 0
  let moved = false
  let last = 0
  let slow = 0
  let restore = 0

  function reset() {
    frame = 0
    restore = 0
    scroll.classList.remove('leon-clear-scrolling')
  }

  function deferRestore() {
    window.clearTimeout(restore)
    // A very late frame may outlive the timer. Let pending scroll events
    // cancel the restore before the browser paints a different material.
    if (frame) {
      window.cancelAnimationFrame(frame)
      frame = 0
    }
    restore = window.setTimeout(() => {
      frame = window.requestAnimationFrame(reset)
    }, 240)
  }

  function sample(now: number) {
    frame = 0
    if (!moved) {
      last = slow = 0
      return
    }
    moved = false
    const elapsed = now - last
    slow = (last && elapsed >= 45 && elapsed < 200) ? slow + 1 : 0
    last = now
    if (slow >= 3) {
      last = slow = 0
      scroll.classList.add('leon-clear-scrolling')
      deferRestore()
      return
    }
    frame = window.requestAnimationFrame(sample)
  }

  function onScroll() {
    if (restore) {
      deferRestore()
      return
    }
    moved = true
    if (!frame)
      frame = window.requestAnimationFrame(sample)
  }

  scroll.addEventListener('scroll', onScroll, { passive: true })
  return () => {
    scroll.removeEventListener('scroll', onScroll)
    window.cancelAnimationFrame(frame)
    window.clearTimeout(restore)
    reset()
  }
}
