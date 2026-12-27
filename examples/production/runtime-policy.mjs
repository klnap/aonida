const buildOnly = new Set([
  '@base-ui/react',
  '@medusajs/icons',
  '@medusajs/ui-preset',
  '@tailwindcss/vite',
  '@visulima/vite-overlay',
  '@vitejs/plugin-react',
  'cmdk',
  'codemirror',
  'media-chrome',
  'react-aria-components',
  '@tanstack/react-form',
  'react-markdown',
  'sonner',
  'tailwind-variants',
  'tailwindcss',
  'vite',
])

export function excludedFromRuntime(name) {
  return buildOnly.has(name) || name.startsWith('@codemirror/') || name.startsWith('@tanstack/')
}
