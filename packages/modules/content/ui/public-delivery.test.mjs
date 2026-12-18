import { JSDOM } from 'jsdom'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test } from 'vite-plus/test'
import { Audio, Image, Video } from '../../media/ui/public-media.js'
import { extractTableOfContents } from '../rich-text/heading-anchors.js'
import { RichText as Editorial, TableOfContents } from '../rich-text/react.js'
import { RichText } from './public-rich-text.js'

const render = (component, props) => JSDOM.fragment(renderToStaticMarkup(h(component, props)))
const text = (value, ...marks) => ({ type: 'text', text: value, marks })
const doc = (...content) => ({ type: 'doc', content })
const heading = (level, anchor) => ({
  type: 'heading',
  attrs: { level, anchor },
  content: [text(anchor)],
})

test('nested fragment navigation addresses the same headings in both delivery paths', () => {
  const data = doc(heading(1, 'łódź'), heading(3, 'port'), heading(2, 'park'), heading(1, 'end'))
  const idPrefix = 'section'
  const toc = render(TableOfContents, {
    data: [...extractTableOfContents(data), { level: 1, id: 'bad id', text: 'skip' }],
    idPrefix,
  })
  expect(toc.querySelectorAll('nav > ul > li')).toHaveLength(2)
  expect(toc.querySelectorAll('li > ul > li')).toHaveLength(2)
  const links = [...toc.querySelectorAll('a')]
  for (const component of [RichText, Editorial]) {
    const body = render(component, { data, idPrefix })
    for (const link of links) {
      const id = decodeURIComponent(link.getAttribute('href').slice(1))
      expect(id).toBe('section-' + link.textContent)
      expect(body.getElementById(id)?.textContent).toBe(link.textContent)
    }
  }
})

test('links must resolve to safe final destinations even with custom renderers', () => {
  const ref = 'cms:ref/articles/doc_01arz3ndektsv4rrffq69g5fav'
  const link = (href) => ({ type: 'link', attrs: { href } })
  const data = doc({
    type: 'paragraph',
    content: [
      text('open', link(ref), { type: 'bold' }),
      text('<script>', link('javascript:alert(1)')),
    ],
  })
  for (const resolved of [ref, undefined, 'javascript:alert(2)', '/article']) {
    const body = render(RichText, {
      data,
      resolveLink: () => resolved,
      renderers: { marks: { link: () => h('a', { href: '/bypass' }) } },
    })
    expect(body.textContent).toBe('open<script>')
    expect(body.querySelector('script')).toBeNull()
    expect([...body.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toEqual(
      resolved === '/article' ? ['/article'] : [],
    )
    expect(body.querySelector('strong').textContent).toBe('open')
  }
})

const url = 'https://media.example.org/item?w=320&fit=crop'
test('public embeds filter resources and posters independently and escape authored captions', () => {
  const asset = { url, width: 800, height: 600, alt: 'Landscape', caption: '<img>' }
  const rejected = { url: url + '&secret=value', caption: 'private' }
  const body = render(RichText, {
    data: doc(
      { type: 'mediaImage', attrs: { asset } },
      { type: 'mediaVideo', attrs: { asset: { ...asset, poster: rejected } } },
      { type: 'mediaImage', attrs: { asset: rejected } },
    ),
  })
  expect(body.querySelectorAll('img')).toHaveLength(1)
  expect(body.querySelector('img').alt).toBe(asset.alt)
  expect(body.querySelector('video').src).toBe(url)
  expect(body.querySelector('video').hasAttribute('poster')).toBe(false)
  expect(body.textContent).toBe('<img><img>')
  expect(render(Video, { data: { ...asset, poster: asset } }).querySelector('video').poster).toBe(
    url,
  )
  expect(render(Audio, { data: asset }).querySelector('audio').src).toBe(url)
})

test.each([
  'https://user@media.example.org/x',
  url + '#private',
  url + '&w=999',
  'data:text/plain,abc',
])('all public players omit an ineligible address %s', (url) => {
  for (const component of [Image, Audio, Video])
    expect(render(component, { data: { url } }).childNodes).toHaveLength(0)
})
