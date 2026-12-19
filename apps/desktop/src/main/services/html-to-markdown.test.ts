import { describe, expect, it } from 'vitest'
import { decodeHtmlEntities, htmlToMarkdown } from './html-to-markdown.js'

describe('html-to-markdown（M13-01）', () => {
  it('strips scripts, styles, comments and hidden template content', () => {
    const html = `
      <html><head><title>Doc</title>
        <style>.a { color: red }</style>
        <script>alert('x')</script>
      </head><body>
        <!-- comment -->
        <noscript>enable js</noscript>
        <template><p>hidden</p></template>
        <p>Hello <strong>world</strong></p>
      </body></html>
    `
    const output = htmlToMarkdown(html)
    expect(output).toBe('# Doc\n\nHello **world**')
    expect(output).not.toContain('alert')
    expect(output).not.toContain('hidden')
    expect(output).not.toContain('color: red')
  })

  it('converts headings, paragraphs, links and images to markdown', () => {
    const html = `
      <h1>Intro</h1>
      <p>See <a href="/docs?a=1">the docs</a> and <a href="https://other.example/x">other</a>.</p>
      <img src="/img/a.png" alt="diagram">
    `
    const output = htmlToMarkdown(html, { baseUrl: 'https://example.com/page' })
    expect(output).toContain('# Intro')
    expect(output).toContain('See [the docs](https://example.com/docs?a=1)')
    expect(output).toContain('[other](https://other.example/x)')
    expect(output).toContain('![diagram](https://example.com/img/a.png)')
  })

  it('converts unordered and ordered lists', () => {
    const output = htmlToMarkdown(
      '<ul><li>one</li><li><strong>two</strong></li></ul><ol><li>first</li><li>second</li></ol>',
    )
    expect(output).toContain('- one')
    expect(output).toContain('- **two**')
    expect(output).toContain('1. first')
    expect(output).toContain('2. second')
  })

  it('preserves fenced code blocks and inline code', () => {
    const html =
      '<p>Run <code>npm test</code> now.</p><pre><code class="language-ts">const a = 1 &lt; 2\nif (a) {}</code></pre>'
    const output = htmlToMarkdown(html)
    expect(output).toContain('Run `npm test` now.')
    expect(output).toContain('```ts\nconst a = 1 < 2\nif (a) {}\n```')
  })

  it('decodes named and numeric entities', () => {
    expect(decodeHtmlEntities('&amp; &lt; &#65; &#x42; &mdash; &unknown;')).toBe(
      '& < A B — &unknown;',
    )
    expect(htmlToMarkdown('<p>A&nbsp;&amp;&nbsp;B</p>')).toBe('A & B')
  })

  it('converts tables rows with separators and blockquotes', () => {
    const output = htmlToMarkdown(
      '<table><tr><th>Name</th><th>Value</th></tr><tr><td>a</td><td>1</td></tr></table>' +
        '<blockquote><p>quoted line</p></blockquote>',
    )
    expect(output).toContain('Name | Value')
    expect(output).toContain('a | 1')
    expect(output).toContain('> quoted line')
  })

  it('handles plain text and malformed markup without throwing', () => {
    expect(htmlToMarkdown('just text')).toBe('just text')
    expect(htmlToMarkdown('<p>unclosed <b>bold</p>')).toBe('unclosed bold')
  })

  it('keeps relative and empty links readable without a base URL', () => {
    expect(htmlToMarkdown('<a href="/x">link</a>')).toBe('[link](/x)')
    expect(htmlToMarkdown('<a href=" ">link</a>')).toBe('[link]()')
    expect(htmlToMarkdown('<a href="/x">link</a>', { baseUrl: 'not a url' })).toBe('[link](/x)')
    expect(htmlToMarkdown("<a href='https://a.example'>a</a>")).toBe('[a](https://a.example)')
    expect(htmlToMarkdown('<a href=https://b.example>b</a>')).toBe('[b](https://b.example)')
    expect(htmlToMarkdown('<a>plain</a>')).toBe('plain')
    expect(htmlToMarkdown('<a href="https://x"></a>')).toBe('')
  })

  it('handles images without src or alt and skips empty blocks', () => {
    expect(htmlToMarkdown('<img alt="no src">')).toBe('')
    expect(htmlToMarkdown('<img src="/a.png">')).toBe('![](/a.png)')
    expect(htmlToMarkdown('<ul><li> </li><li>ok</li></ul>')).toContain('- ok')
    expect(htmlToMarkdown('<h2> </h2><p>text</p>')).toBe('text')
    expect(htmlToMarkdown('<blockquote> </blockquote>')).toBe('')
    expect(htmlToMarkdown('<title></title><p>x</p>')).toBe('x')
  })

  it('fences code blocks safely and handles empty or backtick inline code', () => {
    const preClass = htmlToMarkdown('<pre class="language-js">const x = `a`</pre>')
    expect(preClass).toContain('```js\nconst x = `a`\n```')
    const triple = htmlToMarkdown('<pre>a ``` b</pre>')
    expect(triple).toContain('````\na ``` b\n````')
    expect(htmlToMarkdown('<p>a<code>   </code>b</p>')).toBe('ab')
    expect(htmlToMarkdown('<p><code>a ` b</code></p>')).toBe('`` a ` b ``')
  })

  it('keeps invalid numeric entities and avoids a duplicate title heading', () => {
    expect(decodeHtmlEntities('&#0; &#999999999; &#x110000; &#65;')).toBe(
      '&#0; &#999999999; &#x110000; A',
    )
    expect(htmlToMarkdown('<title>Only</title>')).toBe('# Only')
    expect(htmlToMarkdown('<title>Doc</title><h1>Doc</h1>')).toBe('# Doc')
  })
})
