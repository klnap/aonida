import { isAbsolute } from 'node:path'
import errorOverlay from '@visulima/vite-overlay'
import type { OverlayConfig } from '@visulima/vite-overlay'
import type { ErrorPayload, HotPayload, Plugin } from 'vite'

type ViteDiagnostic = ErrorPayload['err']

export function createDashboardOverlay(): Plugin {
  // This Visulima release requires a console method. React reports caught errors explicitly.
  const overlay = errorOverlay({ forwardedConsoleMethods: ['debug'], overlay: dashboardOverlay })
  const configure = overlay.configureServer
  if (typeof configure !== 'function') return overlay

  return {
    ...overlay,
    configureServer(server) {
      const channel = server.ws
      const send = channel.send.bind(channel)
      const originalDiagnostics = new WeakMap<ErrorPayload, ViteDiagnostic>()

      // Visulima enriches err in place on the same HMR envelope before broadcasting.
      channel.send = (payload: HotPayload | string, data?: unknown) => {
        if (typeof payload === 'string') return send(payload, data)
        const diagnostic = payload.type === 'error' ? originalDiagnostics.get(payload) : undefined
        if (payload.type !== 'error' || !diagnostic) return send(payload)
        return send({ ...payload, err: preserveDiagnostic(payload.err, diagnostic, server.config.root) })
      }

      const configured = configure.call(this, server)
      const enhance = channel.send.bind(channel)
      channel.send = (payload: HotPayload | string, data?: unknown) => {
        if (typeof payload === 'string') return enhance(payload, data)
        if (payload.type !== 'error' || Array.isArray(payload.err.errors)) return enhance(payload)
        const diagnostic = payload.err
        const file = sourceFile(diagnostic)
        const loc = sourceLocation(diagnostic, file)
        const envelope: ErrorPayload = { ...payload, err: {
          ...diagnostic,
          name: diagnostic.name,
          message: diagnostic.message,
          stack: diagnostic.stack,
          ...(file && loc ? { sourceFile: file } : {}),
          ...(loc ? { line: loc.line, column: Math.max(1, loc.column) } : {}),
        } }
        originalDiagnostics.set(envelope, diagnostic)
        return enhance(envelope)
      }
      return configured
    },
  }
}

function sourceFile(diagnostic: ViteDiagnostic): string | undefined {
  const file = [diagnostic.loc?.file, diagnostic.sourceFile, diagnostic.id].find(
    (candidate): candidate is string => typeof candidate === 'string' && !candidate.includes('\0') && isAbsolute(candidate),
  )
  return file?.split('?')[0]
}

function sourceLocation(diagnostic: ViteDiagnostic, file: string | undefined): ViteDiagnostic['loc'] {
  const loc = diagnostic.loc
  if (!file || !loc || (loc.file && loc.file.split('?')[0] !== file)) return
  return loc
}

function preserveDiagnostic(enriched: ViteDiagnostic, diagnostic: ViteDiagnostic, rootPath: string): ViteDiagnostic {
  const [primary = {}, ...additional] = Array.isArray(enriched.errors) ? enriched.errors : []
  const name = diagnostic.name && diagnostic.name !== 'Error' ? diagnostic.name : primary.name
  const moduleLoading = primary.name === 'ImportResolutionError' || primary.name === 'FailedToLoadModuleSSR' ||
    diagnostic.code === 'ERR_LOAD_URL' || diagnostic.code === 'ERR_MODULE_NOT_FOUND'
  const build = Boolean(diagnostic.plugin || diagnostic.loc || diagnostic.frame)
  const category = moduleLoading ? 'Module loading error' : build ? 'Build error' : 'Server error'
  const title = typeof name === 'string' && name !== 'Error' && name !== 'ImportResolutionError' && name !== 'FailedToLoadModuleSSR'
    ? `${category} · ${name}` : category
  const file = sourceFile(diagnostic)
  const loc = sourceLocation(diagnostic, file)
  const frame = diagnostic.frame
  const nativeSourceMatches = Boolean(loc && primary.originalFilePath === file && primary.originalFileLine === loc.line)
  const useNativeSource = !build || nativeSourceMatches
  // The native frame slot takes HTML. Escape Vite's verbatim text before passing a fallback.
  const fallbackFrame = frame ? `<pre class="vite-diagnostic-frame"><code>${frame
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')}</code></pre>` : undefined

  return {
    ...enriched,
    message: diagnostic.message,
    stack: diagnostic.stack,
    rootPath: enriched.rootPath || rootPath,
    errorType: 'server',
    errors: [{
      ...primary,
      name: title,
      message: diagnostic.message,
      stack: primary.stack || diagnostic.stack,
      originalFilePath: file ?? (useNativeSource ? primary.originalFilePath : undefined),
      originalFileLine: loc?.line ?? (useNativeSource ? primary.originalFileLine : undefined),
      originalFileColumn: loc?.column ?? (useNativeSource ? primary.originalFileColumn : undefined),
      originalCodeFrameContent: (useNativeSource ? primary.originalCodeFrameContent : undefined) || fallbackFrame,
      compiledCodeFrameContent: useNativeSource ? primary.compiledCodeFrameContent : undefined,
      originalSnippet: frame || (useNativeSource ? primary.originalSnippet : undefined),
    }, ...additional],
  }
}

// These selectors target the Shadow DOM rendered by Visulima 2.0.42.
const dashboardOverlay = {
  balloon: {
    position: 'bottom-right',
    icon: `data:image/svg+xml,${encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="none" stroke="#e5484d" stroke-width="1.5" stroke-linecap="round"><circle cx="8" cy="8" r="6.25"/><path d="M8 4.75v3.75m0 2.5h.01"/></svg>',
    )}`,
  },
  customCSS: `
    :host {
      --ono-v-dialog-max-width: 960px;
      --overlay-ui: Inter, ui-sans-serif, system-ui, sans-serif;
      --overlay-code: "Roboto Mono", ui-monospace, monospace;
      --overlay-code-font: 400 13px/1.6 var(--overlay-code);
    }

    #__v_o__root {
      --overlay-inset: clamp(12px, 4vw, 24px);
      --overlay-top: clamp(12px, 6dvh, 56px);
      --overlay-code-surface: #f6f7f9;
      padding: var(--overlay-top) var(--overlay-inset) var(--overlay-inset);
    }

    #__v_o__root.dark { --overlay-code-surface: #18181c; }
    #__v_o__backdrop { background: rgb(9 9 11 / 42%); }

    #__v_o__panel {
      max-height: min(85dvh, calc(100dvh - var(--overlay-top) - var(--overlay-inset)));
      border-radius: 12px;
      border-top: 2px solid var(--ono-v-red-orange);
      box-shadow: 0 20px 56px rgb(0 0 0 / 25%);
      font: 14px/1.5 var(--overlay-ui);
      color: var(--ono-v-text);
      overflow-y: auto;
      overscroll-behavior: contain;
    }

    /* Let the panel scroll with the expanded stack. Keep the controls in view. */
    #__v_o__panel > .devtools-content-scroll {
      flex: 0 0 auto;
      overflow: visible;
    }

    #__v_o__notch {
      position: sticky;
      top: 0;
      z-index: 2;
      min-height: 44px;
      flex-wrap: wrap;
      justify-content: space-between;
      background: var(--ono-v-surface);
    }

    #__v_o__editor { display: none !important; }

    #__v_o__notch .v-o-label,
    #__v_o__stacktrace > summary {
      font: 600 13px/1.4 var(--overlay-ui);
      letter-spacing: normal;
      text-transform: lowercase;
    }

    #__v_o__notch .v-o-label { display: block; }
    #__v_o__notch .v-o-label::first-letter,
    #__v_o__stacktrace > summary::first-letter { text-transform: uppercase; }

    /* Visulima's fixed runtime label belongs to its client payloads only. */
    #__v_o__root[data-error-type="server"] #__v_o__notch .v-o-label { display: none; }

    .error-overlay-pagination:has(#__v_o__error-overlay-pagination-previous:disabled):has(#__v_o__error-overlay-pagination-next:disabled)
      :is(.error-overlay-pagination-button, #__v_o__error-overlay_pagination_count) {
      display: none;
    }

    #__v_o__notch button,
    #__v_o__mode button { border-radius: 6px; }

    #__v_o__panel :is(button, summary):focus-visible {
      outline: 2px solid var(--ono-v-text-muted);
      outline-offset: -2px;
    }

    #__v_o__header {
      flex-shrink: 0;
      align-items: flex-start;
      flex-wrap: wrap;
      gap: 8px;
      padding: 20px var(--overlay-inset) 0;
      border-bottom: 0;
    }

    #__v_o__title {
      min-width: 0;
      flex: 1 1 20rem;
      flex-direction: column;
      align-items: flex-start;
      gap: 6px;
    }

    #__v_o__heading {
      font: 600 20px/1.3 var(--overlay-ui);
      color: color-mix(in srgb, var(--ono-v-text) 78%, var(--ono-v-red-orange));
      overflow-wrap: anywhere;
    }

    #__v_o__filelink {
      margin-inline-start: 0;
      max-width: 100%;
      font: var(--overlay-code-font);
      text-align: start;
      overflow-wrap: anywhere;
    }

    #__v_o__message {
      margin: 0;
      padding: 12px var(--overlay-inset) 18px;
      border: 0;
      background: transparent;
      color: var(--ono-v-text);
      font: 400 14px/1.55 var(--overlay-ui);
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }

    /* Vite may supply only a multiline compiler diagnostic as the message. */
    #__v_o__root[data-error-type="server"] #__v_o__message {
      font: var(--overlay-code-font);
      white-space: pre;
      overflow-wrap: normal;
      overflow-x: auto;
    }

    #__v_o__root[data-error-type="server"] .devtools-content-scroll:has(.no-code-frame) #__v_o__message {
      margin: 12px var(--overlay-inset) 18px;
      padding: 12px 14px;
      border: 1px solid var(--ono-v-border);
      border-radius: 8px;
      background: var(--overlay-code-surface);
    }

    #__v_o__body,
    #__v_o__overlay { min-width: 0; }

    #__v_o__solutions_container { max-height: none; }

    #__v_o__overlay {
      padding: 0 var(--overlay-inset) 18px;
      overflow: visible;
    }

    #__v_o__overlay :is(.shiki, .vite-diagnostic-frame) {
      margin: 0;
      border: 1px solid var(--ono-v-border);
      border-radius: 8px;
      padding: 12px 14px;
      background-color: var(--overlay-code-surface) !important;
      max-height: none;
      overflow-x: auto;
      font: var(--overlay-code-font);
      white-space: pre;
      overflow-wrap: normal;
    }

    #__v_o__overlay pre code {
      font: inherit;
      white-space: inherit;
    }

    #__v_o__overlay .error-line {
      display: inline-block;
      min-width: 100%;
      background-color: color-mix(in srgb, var(--ono-v-red-orange) 12%, transparent) !important;
      box-shadow: inset 2px 0 var(--ono-v-red-orange);
    }

    #__v_o__overlay .no-code-frame {
      padding: 0;
      color: var(--ono-v-text-muted);
      font: 13px/1.5 var(--overlay-ui);
    }

    /* The server diagnostic above remains visible when there is no separate frame. */
    #__v_o__root[data-error-type="server"] #__v_o__body:has(.no-code-frame),
    #__v_o__stacktrace:not(:has(> div > .frame:not(:empty))) { display: none; }

    #__v_o__stacktrace > summary {
      display: block;
      padding-inline: var(--overlay-inset);
      color: var(--ono-v-text);
    }

    #__v_o__stacktrace > summary > .dui {
      float: left;
      margin: 3px 8px 0 0;
    }

    #__v_o__stacktrace > div {
      max-height: none;
      padding: 4px var(--overlay-inset) 8px;
      overflow-x: auto;
      font: var(--overlay-code-font);
      white-space: pre;
    }

    #__v_o__stacktrace .frame { padding-block: 4px; }
    #__v_o__stacktrace .stack-link {
      font: inherit;
      white-space: inherit;
    }

    @media (max-width: 560px) {
      #__v_o__history_timestamp {
        position: static;
        transform: none;
        order: 1;
        width: 100%;
        padding: 0 12px 6px;
      }
    }

    /* The balloon is a sibling of the themed panel root. */
    #__v_o__balloon_group {
      color-scheme: light;
      right: max(16px, env(safe-area-inset-right)) !important;
      bottom: max(16px, env(safe-area-inset-bottom)) !important;
      border: 1px solid light-dark(#dedee2, #38383c);
      border-radius: 999px;
      background: light-dark(#fff, #202023);
      color: light-dark(#202023, #f3f3f4);
      box-shadow: 0 4px 16px rgb(0 0 0 / 18%);
      font: 500 13px/1.25 var(--overlay-ui);
    }

    #__v_o__root.dark ~ #__v_o__balloon_group {
      color-scheme: dark;
    }

    /* Override the native red fills and white label set inline. */
    #__v_o__balloon_group button {
      min-height: 36px;
      border-radius: inherit;
      background: transparent !important;
      color: inherit;
    }

    #__v_o__balloon_group button:hover {
      background: light-dark(#f4f4f5, #303034) !important;
    }

    #__v_o__balloon_group button:focus-visible {
      outline: 2px solid currentColor;
      outline-offset: -2px;
    }

    #__v_o__balloon_close {
      width: 34px;
      border-left: 0 !important;
    }

    #__v_o__balloon_count,
    #__v_o__balloon_text {
      color: inherit !important;
      font: inherit;
      letter-spacing: normal;
      text-transform: lowercase;
    }
  `,
} satisfies OverlayConfig
