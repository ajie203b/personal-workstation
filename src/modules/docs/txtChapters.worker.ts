import { indexTxt } from './txtChapters'

self.onmessage = (event: MessageEvent<string>) => self.postMessage(indexTxt(event.data))
