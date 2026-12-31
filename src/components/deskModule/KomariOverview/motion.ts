interface Spring {
  position: number
  velocity: number
}

// Exact critically damped solution. Retargeting changes only the destination.
function advance(spring: Spring, target: number, response: number, seconds: number) {
  const w = 2 * Math.PI / response
  const distance = spring.position - target
  const slope = spring.velocity + w * distance
  const decay = Math.exp(-w * seconds)
  spring.position = target + (distance + slope * seconds) * decay
  spring.velocity = (spring.velocity - w * slope * seconds) * decay
  if (Math.abs(spring.position - target) < 0.0005 && Math.abs(spring.velocity) < 0.008) {
    spring.position = target
    spring.velocity = 0
  }
}

export function createOverviewMotion() {
  const shell = { position: 0, velocity: 0 }
  const details = { position: 0, velocity: 0 }

  function step(open: boolean, elapsed: number, reduced = false) {
    const target = Number(open)
    if (reduced) {
      shell.position = details.position = target
      shell.velocity = details.velocity = 0
    }
    // Subdivide a slow frame only to resolve when the body starts appearing.
    for (let left = reduced ? 0 : Math.min(elapsed, 1); left > 0; left -= 1 / 120) {
      const dt = Math.min(left, 1 / 120)
      advance(details, Number(open && shell.position > 0.53), 0.32, dt)
      advance(shell, target, 0.396, dt)
    }
    const t = Math.max(0, Math.min(1, (shell.position - 0.55) / 0.37))
    return {
      expansion: shell.position,
      opacity: details.position * t * t * (3 - 2 * t),
      offset: (1 - details.position) * 5,
      settled: shell.position === target && details.position === target && !shell.velocity && !details.velocity,
    }
  }

  return { step }
}
