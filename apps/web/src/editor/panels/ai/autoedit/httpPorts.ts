/** The music library and the trends feed of the host, as the app reaches them. */
import { api } from '@/api/index.ts'
import { musicOver, trendsOver, type Request } from './ports.ts'

const request: Request = (method, path, init) => api.request(method, path, init)

export const httpMusic = musicOver(request)
export const httpTrends = trendsOver(request)
