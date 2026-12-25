import { useId } from 'react'
import vllmAscendLogo from '../assets/vllm-ascend-logo.png'
import './BrandMark.css'

interface BrandMarkProps { className?: string; title?: string; compact?: boolean }

export default function BrandMark({ className = '', title, compact }: BrandMarkProps) {
  const filterId = useId()
  if (compact) {
    // Crop the two colored marks from the same 428 × 73 source, without shrinking the type.
    return (
      <svg width="48" height="30" viewBox="0 0 106 64" role="img" aria-label={title}>
        <svg y="13" width="42" height="42" viewBox="29 23 41 41" overflow="hidden">
          <image href={vllmAscendLogo} width="428" height="73" />
        </svg>
        <svg x="46" width="60" height="64" viewBox="236 0 60 65" overflow="hidden">
          <image href={vllmAscendLogo} width="428" height="73" />
        </svg>
      </svg>
    )
  }

  return (
    <>
      {/* Only recolor the white lettering of the shared PNG on light surfaces. */}
      <svg width="0" height="0" aria-hidden="true" style={{ position: 'absolute' }}>
        <defs>
          <filter id={filterId} colorInterpolationFilters="sRGB">
            <feColorMatrix
              type="matrix"
              values="0 0 0 0 0.07
                      0 0 0 0 0.10
                      0 0 0 0 0.17
                      4 4 4 0 -9"
            />
            <feComposite in2="SourceGraphic" operator="atop" />
          </filter>
        </defs>
      </svg>
      <img
        className={`brand-logo-image ${className}`.trim()}
        src={vllmAscendLogo}
        style={{ filter: `url(#${filterId})` }}
        alt={title || ''}
        aria-hidden={title ? undefined : true}
      />
    </>
  )
}
