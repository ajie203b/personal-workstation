import { useEffect, useState } from 'react'
import { isNative, isTauri } from '@/lib/native'
import { fetchSubscriptionImage } from './containerBridge'

interface Props {
  src: string
  referer?: string
  headers?: Record<string, string>
  alt?: string
  className?: string
}

/**
 * 订阅源智能图片组件：
 * 1. 先直接由浏览器加载（最快）；
 * 2. 若遇防盗链 403 / 跨协议混合内容 / 代理图床加载失败，自动走客户端原生通道带源站 Referer 与自定义头拉取回退；
 * 3. 若仍失败则优雅隐藏占位，不显示丑陋的裂图图标。
 */
export function SmartSubscriptionImage({ src, referer, headers, alt = '', className }: Props) {
  const [resolvedSrc, setResolvedSrc] = useState(src)
  const [triedProxy, setTriedProxy] = useState(false)
  const [hidden, setHidden] = useState(false)

  useEffect(() => {
    setResolvedSrc(src)
    setTriedProxy(false)
    setHidden(false)
  }, [src])

  if (hidden || !resolvedSrc) return null

  const handleError = () => {
    if (!triedProxy && (isTauri() || isNative()) && /^https?:\/\//i.test(src)) {
      setTriedProxy(true)
      void fetchSubscriptionImage(src, referer, headers).then((dataUrl) => {
        if (dataUrl) setResolvedSrc(dataUrl)
        else setHidden(true)
      })
      return
    }
    setHidden(true)
  }

  return (
    <img
      src={resolvedSrc}
      alt={alt}
      loading="lazy"
      onError={handleError}
      className={className}
    />
  )
}
