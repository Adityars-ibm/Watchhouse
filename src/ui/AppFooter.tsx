import { useEffect, useRef } from 'react'
import { christmasBeaver } from '../art.ts'

const SNOWFLAKES = [
  { left: '3%', delay: '0s', duration: '8.5s', size: 2 },
  { left: '8%', delay: '3.1s', duration: '10s', size: 3 },
  { left: '14%', delay: '1.4s', duration: '9.2s', size: 2 },
  { left: '20%', delay: '4.2s', duration: '11s', size: 2 },
  { left: '26%', delay: '0.8s', duration: '8.8s', size: 3 },
  { left: '32%', delay: '2.7s', duration: '10.4s', size: 2 },
  { left: '38%', delay: '5.1s', duration: '9.6s', size: 2 },
  { left: '44%', delay: '1.9s', duration: '11.2s', size: 3 },
  { left: '50%', delay: '0.3s', duration: '9s', size: 2 },
  { left: '56%', delay: '3.6s', duration: '10.8s', size: 2 },
  { left: '62%', delay: '2.1s', duration: '8.7s', size: 3 },
  { left: '68%', delay: '4.7s', duration: '10.2s', size: 2 },
  { left: '74%', delay: '1.1s', duration: '9.8s', size: 2 },
  { left: '80%', delay: '3.9s', duration: '11.4s', size: 3 },
  { left: '86%', delay: '0.5s', duration: '9.1s', size: 2 },
  { left: '91%', delay: '2.9s', duration: '10.6s', size: 2 },
  { left: '96%', delay: '4.4s', duration: '9.4s', size: 3 },
  { left: '53%', delay: '5.6s', duration: '10s', size: 2 },
] as const

const SNOWBED_PATH =
  'M0,26 C8,18 22,12 44,10 C68,8 84,12 108,11 C132,10 152,14 176,12 C202,10 226,13 252,10 C278,7 302,11 328,12 C356,13 378,8 408,9 C436,10 462,14 492,11 C522,8 548,13 578,12 C606,11 632,7 662,10 C690,13 718,9 748,11 C776,13 804,10 832,12 C860,14 888,9 918,10 C946,11 974,14 1002,11 C1030,8 1058,12 1086,10 C1114,8 1142,10 1166,13 C1182,15 1193,20 1200,26 Z'

export function AppFooter() {
  const beaverRef = useRef<HTMLCanvasElement>(null)
  const year = new Date().getFullYear()

  useEffect(() => {
    if (beaverRef.current) christmasBeaver(beaverRef.current)
  }, [])

  return (
    <footer className="wh-app-footer" aria-label="Watchhouse holiday footer">
      <svg
        className="wh-xmas-snowbed"
        viewBox="0 0 1200 26"
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        <defs>
          <linearGradient id="whSnowbedGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#f5f9ff" />
            <stop offset="55%" stopColor="#dceafb" />
            <stop offset="100%" stopColor="#c4daf6" />
          </linearGradient>
        </defs>
        <path d={SNOWBED_PATH} fill="url(#whSnowbedGrad)" />
      </svg>

      <div className="wh-xmas-snow" aria-hidden="true">
        {SNOWFLAKES.map((flake, idx) => (
          <span
            key={idx}
            className="wh-xmas-flake"
            style={{
              left: flake.left,
              width: `${flake.size}px`,
              height: `${flake.size}px`,
              animationDelay: flake.delay,
              animationDuration: flake.duration,
            }}
          />
        ))}
      </div>

      <div className="wh-app-footer-inner">
        <div className="wh-app-footer-brand">
          <canvas
            ref={beaverRef}
            width={22}
            height={26}
            className="wh-xmas-beaver"
            aria-hidden="true"
          />
          <span className="wh-app-footer-title">Watchhouse</span>
        </div>

        <p className="wh-app-footer-note">
          Season&apos;s greetings from the floor · {year}
        </p>

        <span className="wh-app-footer-spacer" aria-hidden="true" />
      </div>

      <svg
        className="wh-xmas-snowbank-svg"
        viewBox="0 0 1200 26"
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        <defs>
          <linearGradient id="whSnowbankGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#f0f6ff" stopOpacity="0.88" />
            <stop offset="60%" stopColor="#d4e4f8" stopOpacity="0.8" />
            <stop offset="100%" stopColor="#b8d0ee" stopOpacity="0.72" />
          </linearGradient>
        </defs>
        <path d={SNOWBED_PATH} fill="url(#whSnowbankGrad)" />
      </svg>
    </footer>
  )
}
