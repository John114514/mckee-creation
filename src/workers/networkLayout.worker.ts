import { buildNetworkLayout } from '../lib/network'
import type {
  NetworkLayoutRequest,
  NetworkLayoutResponse,
} from '../lib/networkLayoutMessages'

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<NetworkLayoutRequest>) => void) | null
  postMessage: (message: NetworkLayoutResponse) => void
}

scope.onmessage = (event) => {
  const { requestId, signature, book, volumeId } = event.data
  try {
    const layout = buildNetworkLayout(book, volumeId)
    scope.postMessage({ requestId, signature, layout })
  } catch (error) {
    scope.postMessage({
      requestId,
      signature,
      error: error instanceof Error ? error.message : '关系网布局失败',
    })
  }
}

export {}