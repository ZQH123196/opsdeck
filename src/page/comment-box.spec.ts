/** 锁死编辑器回读的比对口径：排版改写不算内容不一致。 */

import { describe, expect, it } from 'vitest'

import { editorTextMatches, normalizeEditorText } from './comment-box.js'

describe('normalizeEditorText', () => {
  it('去掉空白与零宽字符', () => {
    expect(normalizeEditorText('a\n\u200b\nb')).toBe('ab')
    expect(normalizeEditorText(' 中 文 ')).toBe('中文')
  })
})

describe('editorTextMatches', () => {
  it('换行与零宽字符不影响判定', () => {
    const actual = '第一行\n\u200b\n第二行'
    expect(editorTextMatches(actual, '第一行\n\n第二行')).toBe(true)
  })

  it('内容少一段就不算匹配', () => {
    expect(editorTextMatches('第一行', '第一行\n第二行')).toBe(false)
  })

  it('空期望值不算匹配', () => {
    expect(editorTextMatches('任意', '')).toBe(false)
  })
})
