import Markdown from 'react-markdown'

export function MarkdownPreview({ value }: { value: string }) {
  return <div className="grid max-h-96 gap-3 overflow-auto text-sm [&_a]:underline [&_blockquote]:border-s-2 [&_blockquote]:ps-3 [&_blockquote]:text-ui-fg-subtle [&_code]:rounded [&_code]:bg-ui-bg-subtle [&_code]:px-1 [&_h1]:text-xl [&_h1]:font-semibold [&_h2]:text-lg [&_h2]:font-semibold [&_h3]:font-semibold [&_ol]:list-decimal [&_ol]:ps-6 [&_pre]:overflow-x-auto [&_pre]:rounded-md [&_pre]:bg-ui-bg-subtle [&_pre]:p-3 [&_ul]:list-disc [&_ul]:ps-6">
    <Markdown skipHtml>{value.slice(0, 100_000)}</Markdown>
  </div>
}
