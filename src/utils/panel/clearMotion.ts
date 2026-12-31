// Closed-form unit-mass spring. Retargeting changes only the equilibrium,
// including when Sortable moves a neighbour again before it has settled.
export class Spring {
  value = 0
  target = 0
  velocity = 0
  response: number
  damping = 1

  constructor(response: number) {
    this.response = response
  }

  snap(value = this.target) {
    this.target = this.value = value
    this.velocity = 0
  }

  step(seconds: number) {
    const x = this.value - this.target
    const v = this.velocity
    if (Math.abs(x) < 0.0005 && Math.abs(v) < 0.008) {
      this.snap()
      return false
    }
    const omega = 2 * Math.PI / this.response
    const decay = omega * this.damping
    const envelope = Math.exp(-decay * seconds)
    const frequency = omega * Math.sqrt(1 - this.damping ** 2)
    const cosine = Math.cos(frequency * seconds)
    const sine = frequency ? Math.sin(frequency * seconds) / frequency : seconds
    this.value = this.target + envelope * (x * cosine + (v + decay * x) * sine)
    this.velocity = envelope * (v * cosine - (omega ** 2 * x + decay * v) * sine)
    return true
  }
}

// All samples are viewport pixels. Pausing before release dissipates velocity.
// Sortable alone chooses the destination, independently of these samples.
export class PointerTrail {
  private samples: { x: number; y: number; time: number }[] = []

  add(x: number, y: number, time: number) {
    const points = this.samples
    const last = points[points.length - 1]
    if (last && last.x === x && last.y === y)
      return
    if (last && last.time === time)
      points.pop()
    points.push({ x, y, time })
    while (points.length > 2 && points[1].time < time - 92)
      points.shift()
  }

  speed(time: number) {
    const first = this.samples[0]
    const last = this.samples[this.samples.length - 1]
    if (!first || first === last)
      return { x: 0, y: 0 }
    const k = 1000 / Math.max(12, last.time - first.time) * Math.max(0, 1 - (time - last.time) / 86)
    return {
      x: Math.max(-2050, Math.min(2050, k * (last.x - first.x))),
      y: Math.max(-1420, Math.min(1420, k * (last.y - first.y))),
    }
  }
}
