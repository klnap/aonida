import {
  type CloudflareUploadEnvironment,
  handleCloudflareUpload,
} from './worker.js'

export type { CloudflareUploadEnvironment }
export { handleCloudflareUpload }

// biome-ignore lint/style/noDefaultExport: Cloudflare module Workers require a default fetch handler.
export default {
  async fetch(request: Request, env: CloudflareUploadEnvironment): Promise<Response> {
    if (new URL(request.url).pathname !== '/sanity-storage/upload') {
      await request.body?.cancel().catch(() => undefined)
      return new Response('Not found.', { status: 404 })
    }
    return handleCloudflareUpload(request, env)
  },
}
