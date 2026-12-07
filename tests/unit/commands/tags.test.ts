/**
 * Copyright (c) 2026 Krishnaswamy Subramanian
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in
 * all copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */

// tests/unit/commands/tags.test.ts
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fetchWithCache } from '../../../src/cache.ts'
import { createClient } from '../../../src/client.ts'
import { runTags } from '../../../src/commands/tags.ts'

vi.mock('../../../src/commands/_space.ts', () => ({
  resolveSpace: vi.fn().mockResolvedValue({ name: 'personal', authType: 'api_token', apiToken: 'tok' }),
}))
vi.mock('../../../src/client.ts', () => ({
  createClient: vi.fn(),
}))
vi.mock('../../../src/cache.ts', () => ({
  TTL: { SEARCH: 600_000, OBJECT: 3_600_000, STRUCTURES: 86_400_000 },
  fetchWithCache: vi.fn((_space: string, _key: string, _ttl: number, fn: () => Promise<unknown>) => fn()),
}))

describe('runTags', () => {
  let stdout: string

  beforeEach(() => {
    stdout = ''
    vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => {
      stdout += chunk
      return true
    }) as typeof process.stdout.write)
    vi.clearAllMocks()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('paginates RootTag structure objects and prints title/id table', async () => {
    const structure = vi
      .fn()
      .mockResolvedValueOnce({
        results: [{ id: 'tag-1', structureId: 'RootTag', title: 'ai' }],
        nextCursor: 'cur-1',
        hasMore: true,
      })
      .mockResolvedValueOnce({
        results: [{ id: 'tag-2', structureId: 'RootTag', title: 'homelab' }],
        nextCursor: null,
        hasMore: false,
      })
    vi.mocked(createClient).mockReturnValue({ objects: { structure } } as any)

    await runTags({})

    expect(fetchWithCache).toHaveBeenCalledWith('personal', 'list/type/RootTag.json', 600_000, expect.any(Function))
    expect(structure).toHaveBeenNthCalledWith(1, { structureId: 'RootTag' })
    expect(structure).toHaveBeenNthCalledWith(2, { structureId: 'RootTag', cursor: 'cur-1' })
    expect(stdout).toContain('title')
    expect(stdout).toContain('id')
    expect(stdout).toContain('ai')
    expect(stdout).toContain('tag-1')
    expect(stdout).toContain('homelab')
    expect(stdout).toContain('tag-2')
  })

  it('outputs { results } JSON when --json is set', async () => {
    const rows = [{ id: 'tag-1', structureId: 'RootTag', title: 'ai' }]
    const structure = vi.fn().mockResolvedValue({ results: rows, nextCursor: null, hasMore: false })
    vi.mocked(createClient).mockReturnValue({ objects: { structure } } as any)

    await runTags({ json: true })

    expect(JSON.parse(stdout)).toEqual({ results: rows })
  })

  it('prints (no results) and exits 0 when no tags exist', async () => {
    const structure = vi.fn().mockResolvedValue({ results: [], nextCursor: null, hasMore: false })
    vi.mocked(createClient).mockReturnValue({ objects: { structure } } as any)

    await runTags({})

    expect(stdout).toBe('(no results)\n')
  })

  it('sanitizes terminal control characters in tag table output', async () => {
    const structure = vi.fn().mockResolvedValue({
      results: [{ id: 'tag-\x1b[31m1', structureId: 'RootTag', title: 'ai\x1b]52;c;evil\x07' }],
      nextCursor: null,
      hasMore: false,
    })
    vi.mocked(createClient).mockReturnValue({ objects: { structure } } as any)

    await runTags({})

    expect(stdout).not.toContain('\x1b')
    expect(stdout).not.toContain('\x07')
  })

  it('suppresses output when --quiet is set', async () => {
    const structure = vi.fn().mockResolvedValue({
      results: [{ id: 'tag-1', structureId: 'RootTag', title: 'ai' }],
      nextCursor: null,
      hasMore: false,
    })
    vi.mocked(createClient).mockReturnValue({ objects: { structure } } as any)

    await runTags({ quiet: true })

    expect(stdout).toBe('')
  })
})
