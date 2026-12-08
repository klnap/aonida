import { useEffect, useState } from 'react'
import type { ReactElement, RefCallback } from 'react'
import { cn } from 'cn'
import { Tooltip } from './ui/tooltip.js'

type TextProps = {
  ref: RefCallback<HTMLElement>
  className: string
  children: string
}

export function TruncatedText({ text, className, render }: {
  text: string
  className?: string
  render?: (textProps: TextProps, truncated: boolean) => ReactElement
}) {
  const [element, setElement] = useState<HTMLElement | null>(null)
  const [truncated, setTruncated] = useState(false)

  useEffect(() => {
    if (!element) return

    const measure = () => setTruncated(element.scrollWidth > element.clientWidth)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [element, text])

  const textProps = { ref: setElement, className: cn('truncate', className), children: text }
  const trigger = render
    ? render(textProps, truncated)
    : <span {...textProps} tabIndex={truncated ? 0 : undefined} />

  return <Tooltip.Root disabled={!truncated}>
    <Tooltip.Trigger render={trigger} delay={400} />
    {truncated && <Tooltip.Content className="whitespace-normal">{text}</Tooltip.Content>}
  </Tooltip.Root>
}
