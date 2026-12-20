import type { NetworkLayout, NetworkLayoutBook } from './network'

export interface NetworkLayoutRequest {
  requestId: number
  signature: string
  book: NetworkLayoutBook
  volumeId: string
}

export interface NetworkLayoutResponse {
  requestId: number
  signature: string
  layout?: NetworkLayout
  error?: string
}