export interface ScrollEdgeMetrics {
  scrollTop: number
  clientHeight: number
  scrollHeight: number
  threshold?: number
}

export interface ScrollEdgeState {
  scrollable: boolean
  showTop: boolean
  showBottom: boolean
}

/**
 * Compute whether top and bottom scroll-edge fade masks should appear for a scroll container.
 */
export function computeScrollEdgeState(metrics: ScrollEdgeMetrics): ScrollEdgeState {
  const threshold = Math.max(0, metrics.threshold ?? 6)
  const clientHeight = Math.max(0, Number.isFinite(metrics.clientHeight) ? metrics.clientHeight : 0)
  const scrollHeight = Math.max(0, Number.isFinite(metrics.scrollHeight) ? metrics.scrollHeight : 0)
  const scrollTop = Math.max(0, Number.isFinite(metrics.scrollTop) ? metrics.scrollTop : 0)
  const scrollable = scrollHeight > clientHeight + threshold
  if (!scrollable) {
    return {
      scrollable: false,
      showTop: false,
      showBottom: false,
    }
  }
  return {
    scrollable: true,
    showTop: scrollTop > threshold,
    showBottom: scrollTop + clientHeight < scrollHeight - threshold,
  }
}
