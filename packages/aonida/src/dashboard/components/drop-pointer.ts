/** Use the nearest scrollable viewport with room in the requested direction. */
function scrollAtEdge(hit: Element, y: number) {
  for (let node: Element | null = hit; node; node = node.parentElement) {
    if (node.scrollHeight <= node.clientHeight) continue
    const root = node === document.scrollingElement
    if (!root && !/^(auto|scroll)$/.test(getComputedStyle(node).overflowY)) continue
    const rect = node.getBoundingClientRect()
    const top = root ? 0 : Math.max(0, rect.top)
    const bottom = root ? innerHeight : Math.min(innerHeight, rect.bottom)
    const edge = Math.min(32, (bottom - top) / 3)
    const delta = y < top + edge ? -10 : y > bottom - edge ? 10 : 0
    const previous = node.scrollTop
    if (delta) node.scrollTop += delta
    if (node.scrollTop !== previous) return true
  }
  return false
}

/** Capture on an explicit handle only. Never intercept HTML drag or file events. */
export function trackDropPointer(handle: HTMLButtonElement, start: PointerEvent, callbacks: {
  move(hit: Element | null, event: PointerEvent): void
  finish(hit: Element | null, event: PointerEvent): void
  cancel(): void
}) {
  const { pointerId } = start
  let latest = start
  let active = false
  let frame = 0
  const events = new AbortController()
  const options = { signal: events.signal }
  const hit = () => document.elementFromPoint(latest.clientX, latest.clientY)
  function draw() {
    frame = 0
    const element = hit()
    callbacks.move(element, latest)
    if (!events.signal.aborted && element && scrollAtEdge(element, latest.clientY)) frame = requestAnimationFrame(draw)
  }
  function stop() {
    events.abort()
    cancelAnimationFrame(frame)
    if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId)
  }
  function cancel() {
    stop()
    callbacks.cancel()
  }
  handle.setPointerCapture(pointerId)
  handle.addEventListener('pointermove', event => {
    if (event.pointerId !== pointerId) return
    if (!active && Math.hypot(event.clientX - start.clientX, event.clientY - start.clientY) < 6) return
    active = true
    latest = event
    if (!frame) frame = requestAnimationFrame(draw)
  }, options)
  handle.addEventListener('pointerup', event => {
    if (event.pointerId !== pointerId) return
    latest = event
    stop()
    if (active) callbacks.finish(hit(), event)
    else callbacks.cancel()
  }, options)
  for (const type of ['pointercancel', 'lostpointercapture'] as const) {
    handle.addEventListener(type, event => { if (event.pointerId === pointerId) cancel() }, options)
  }
  window.addEventListener('blur', cancel, options)
  window.addEventListener('keydown', event => { if (event.key === 'Escape') cancel() }, options)
  return stop
}
