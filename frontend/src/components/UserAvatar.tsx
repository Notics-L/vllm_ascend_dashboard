import { useEffect, useState, type CSSProperties } from 'react'
import { Avatar } from 'antd'
import { isApiAvatarUrl } from '../services/auth'
import {
  getAvatarInitial,
  getCachedAvatarObjectUrl,
  invalidateCachedAvatarObjectUrl,
  loadCachedAvatarObjectUrl,
} from './userAvatarHelpers'

export interface UserAvatarProps {
  username?: string | null
  avatarUrl?: string | null
  size?: number | 'small' | 'default' | 'large'
  className?: string
  style?: CSSProperties
  alt?: string
}

function UserAvatar({
  username,
  avatarUrl,
  size,
  className,
  style,
  alt,
}: UserAvatarProps) {
  const normalizedUrl = avatarUrl?.trim() || null
  const isApiUrl = isApiAvatarUrl(normalizedUrl)
  const [loadedEntry, setLoadedEntry] = useState<{ sourceUrl: string; objectUrl: string } | null>(null)
  const [failedUrl, setFailedUrl] = useState<string | null>(null)

  useEffect(() => {
    if (!isApiUrl || !normalizedUrl) return
    if (getCachedAvatarObjectUrl(normalizedUrl)) return

    let active = true
    void loadCachedAvatarObjectUrl(normalizedUrl)
      .then((objectUrl) => {
        if (!active) return
        setLoadedEntry({ sourceUrl: normalizedUrl, objectUrl })
      })
      .catch(() => {
        if (!active) return
        setFailedUrl(normalizedUrl)
      })

    return () => {
      active = false
    }
  }, [isApiUrl, normalizedUrl])

  let resolvedSrc: string | undefined
  if (normalizedUrl && failedUrl !== normalizedUrl) {
    if (!isApiUrl) {
      resolvedSrc = normalizedUrl
    } else {
      resolvedSrc =
        getCachedAvatarObjectUrl(normalizedUrl) ??
        (loadedEntry?.sourceUrl === normalizedUrl ? loadedEntry.objectUrl : undefined)
    }
  }

  const handleError = () => {
    if (normalizedUrl) {
      if (isApiUrl) {
        invalidateCachedAvatarObjectUrl(normalizedUrl)
      }
      setFailedUrl(normalizedUrl)
    }
    return true
  }

  return (
    <Avatar
      size={size}
      src={resolvedSrc}
      alt={alt || (username ? `${username} 的头像` : '用户头像')}
      className={className}
      style={style}
      onError={handleError}
    >
      {getAvatarInitial(username)}
    </Avatar>
  )
}

export default UserAvatar
