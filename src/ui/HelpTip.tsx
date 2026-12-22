import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { HelpCircle } from 'lucide-react'

export type HelpTipProps = {
  content: ReactNode
  /** Accessible name for the icon button. Defaults to 'Help'. */
  label?: string
  align?: 'center' | 'left' | 'right'
  className?: string
}

const VIEWPORT_MARGIN = 12

export function HelpTip({
  content,
  label = 'Help',
  align = 'center',
  className,
}: HelpTipProps) {
  const tipId = useId()
  const wrapRef = useRef<HTMLSpanElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const popRef = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [pinned, setPinned] = useState(false)
  const [shiftX, setShiftX] = useState(0)

  useEffect(() => {
    if (!open) return

    function handlePointerDown(event: PointerEvent) {
      if (!wrapRef.current?.contains(event.target as Node)) {
        setPinned(false)
        setOpen(false)
      }
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        const wasInside = wrapRef.current?.contains(document.activeElement)
        setPinned(false)
        setOpen(false)
        if (wasInside) {
          buttonRef.current?.focus()
        }
      }
    }

    document.addEventListener('pointerdown', handlePointerDown)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [open])

  useLayoutEffect(() => {
    if (!open || !popRef.current) {
      setShiftX(0)
      return
    }
    const rect = popRef.current.getBoundingClientRect()
    let delta = 0
    if (rect.left < VIEWPORT_MARGIN) {
      delta = VIEWPORT_MARGIN - rect.left
    } else if (rect.right > window.innerWidth - VIEWPORT_MARGIN) {
      delta = window.innerWidth - VIEWPORT_MARGIN - rect.right
    }
    if (Math.abs(delta) > 0.5) {
      setShiftX(Math.round(delta))
    }
  }, [open, align])

  const wrapClass = className ? `wh-help-wrap ${className}` : 'wh-help-wrap'

  return (
    <span
      ref={wrapRef}
      className={wrapClass}
      onPointerEnter={(event) => {
        if (event.pointerType === 'mouse') {
          setOpen(true)
        }
      }}
      onPointerLeave={(event) => {
        if (event.pointerType === 'mouse' && !pinned) {
          setOpen(false)
        }
      }}
      onBlur={(event) => {
        const next = event.relatedTarget as Node | null
        if (!wrapRef.current?.contains(next)) {
          setPinned(false)
          setOpen(false)
        }
      }}
    >
      <button
        ref={buttonRef}
        type="button"
        className="wh-help-btn"
        aria-label={label}
        aria-expanded={open}
        aria-describedby={open ? tipId : undefined}
        onClick={(event) => {
          event.stopPropagation()
          setPinned((prev) => {
            const next = !prev
            setOpen(next)
            return next
          })
        }}
        onFocus={(event) => {
          if (event.currentTarget.matches(':focus-visible')) {
            setOpen(true)
          }
        }}
      >
        <HelpCircle aria-hidden="true" />
      </button>
      {open && (
        <div
          ref={popRef}
          id={tipId}
          role="tooltip"
          className="wh-help-pop"
          data-align={align}
          style={
            shiftX !== 0
              ? ({ '--wh-tip-shift': `${shiftX}px` } as React.CSSProperties)
              : undefined
          }
        >
          {content}
        </div>
      )}
    </span>
  )
}
