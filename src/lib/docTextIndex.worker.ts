import { extractBackgroundDocText, prepareDocTextIndex, type BackgroundDocKind } from './documentTextExtraction'

self.onmessage = async (event: MessageEvent<{ kind: BackgroundDocKind; blob: Blob }>) => {
  const { kind, blob } = event.data
  try {
    self.postMessage({ data: prepareDocTextIndex(await extractBackgroundDocText(kind, blob)) })
  } catch {
    self.postMessage({ failed: true })
  }
}
