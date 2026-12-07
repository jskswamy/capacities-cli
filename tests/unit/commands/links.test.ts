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

// tests/unit/commands/links.test.ts
import { Readable } from 'stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fetchWithCache } from '../../../src/cache.ts'
import { createClient, fetchBacklinks } from '../../../src/client.ts'
import { extractOutgoingLinks, runLinks, type RawObject } from '../../../src/commands/links.ts'
import { ExitCode } from '../../../src/errors.ts'

vi.mock('../../../src/commands/_space.ts', () => ({
  resolveSpace: vi.fn().mockResolvedValue({ name: 'personal', authType: 'api_token', apiToken: 'tok' }),
}))
vi.mock('../../../src/client.ts', () => ({
  createClient: vi.fn(),
  fetchBacklinks: vi.fn(),
}))
vi.mock('../../../src/cache.ts', () => ({
  TTL: { SEARCH: 600_000, OBJECT: 3_600_000, STRUCTURES: 86_400_000 },
  fetchWithCache: vi.fn((_space: string, _key: string, _ttl: number, fn: () => Promise<unknown>) => fn()),
}))

describe('extractOutgoingLinks', () => {
  it('extracts entity properties, richText links, nested blocks, excludes URLs & self-links, sanitizes & dedupes', () => {
    const obj: RawObject = {
      properties: {
        tags: { type: 'entity', entity: [{ id: 'tag-1' }, { id: 'self-id' }, { id: 'tag-1' }] },
        notes: {
          type: 'richText',
          richText: {
            value: [
              { type: 'LinkToken', entityId: 'ent-rt', text: 'Note\nLink' },
              { type: 'LinkToken', url: 'https://example.com', text: 'External' },
            ],
          },
        },
        website: { type: 'url' },
      },
      blocks: {
        content: [
          {
            type: 'TextBlock',
            tokens: [
              { type: 'LinkToken', entityId: 'ent-1', text: '' },
              { type: 'LinkToken', entityId: 'ent-1', text: 'Tailscale\tVPN' },
              { type: 'LinkToken', url: 'https://tailscale.com', text: 'Web' },
            ],
            blocks: [{ type: 'EntityBlock', entityId: 'ent-embedded' }],
          },
          {
            type: 'GroupBlock',
            blocks: [{ type: 'EntityBlock', entityId: null }],
          },
          {
            type: 'GridBlock',
            columns: [[{ type: 'TextBlock', tokens: [{ type: 'LinkToken', entityId: 'ent-grid', text: 'GridRef' }] }]],
          },
        ],
      },
    }

    expect(extractOutgoingLinks(obj, 'self-id')).toEqual([
      { id: 'tag-1', source: 'property:tags' },
      { id: 'ent-rt', source: 'property:notes', label: 'Note Link' },
      { id: 'ent-1', source: 'inline', label: 'Tailscale VPN' },
      { id: 'ent-embedded', source: 'block' },
      { id: 'ent-grid', source: 'inline', label: 'GridRef' },
    ])
  })

  it('handles objects with missing properties and blocks safely', () => {
    expect(extractOutgoingLinks({}, 'self-id')).toEqual([])
  })
})

describe('runLinks', () => {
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

  it('fetches incoming and outgoing in parallel by default and prints table + JSON', async () => {
    const get = vi.fn().mockResolvedValue({
      properties: { tags: { type: 'entity', entity: [{ id: 'tag-1' }] } },
      blocks: {},
    })
    vi.mocked(createClient).mockReturnValue({ object: { get } } as any)
    vi.mocked(fetchBacklinks).mockResolvedValue({
      results: [{ id: 'inc-1', structureId: 'RootDailyNote', title: 'Daily Note' }],
      nextCursor: null,
      hasMore: false,
    })

    await runLinks('obj-1', { json: true })

    expect(fetchWithCache).toHaveBeenCalledWith('personal', 'links/incoming/obj-1.json', 600_000, expect.any(Function))
    expect(fetchWithCache).toHaveBeenCalledWith('personal', 'object-raw/obj-1.json', 3_600_000, expect.any(Function))
    expect(JSON.parse(stdout)).toEqual({
      objectId: 'obj-1',
      incoming: [{ id: 'inc-1', structureId: 'RootDailyNote', title: 'Daily Note' }],
      outgoing: [{ id: 'tag-1', source: 'property:tags' }],
    })
  })

  it('fetches only incoming when --incoming is passed and omits outgoing in JSON', async () => {
    const get = vi.fn()
    vi.mocked(createClient).mockReturnValue({ object: { get } } as any)
    vi.mocked(fetchBacklinks).mockResolvedValue({
      results: [{ id: 'inc-1', structureId: 'RootPage', title: 'Home' }],
      nextCursor: null,
      hasMore: false,
    })

    await runLinks('obj-1', { incoming: true, json: true })

    expect(get).not.toHaveBeenCalled()
    expect(JSON.parse(stdout)).toEqual({
      objectId: 'obj-1',
      incoming: [{ id: 'inc-1', structureId: 'RootPage', title: 'Home' }],
    })
  })

  it('fetches only outgoing when --outgoing is passed and omits incoming in JSON', async () => {
    const get = vi.fn().mockResolvedValue({
      properties: { tags: { type: 'entity', entity: [{ id: 'tag-1' }] } },
    })
    vi.mocked(createClient).mockReturnValue({ object: { get } } as any)

    await runLinks('obj-1', { outgoing: true, json: true })

    expect(fetchBacklinks).not.toHaveBeenCalled()
    expect(JSON.parse(stdout)).toEqual({
      objectId: 'obj-1',
      outgoing: [{ id: 'tag-1', source: 'property:tags' }],
    })
  })

  it('reads objectId from piped stdin when omitted', async () => {
    const get = vi.fn().mockResolvedValue({})
    vi.mocked(createClient).mockReturnValue({ object: { get } } as any)
    vi.mocked(fetchBacklinks).mockResolvedValue({ results: [], nextCursor: null, hasMore: false })
    vi.spyOn(process, 'stdin', 'get').mockReturnValue(Readable.from([Buffer.from('piped-id\tTitle\n')]) as any)

    await runLinks(undefined, {})

    expect(get).toHaveBeenCalledWith({ id: 'piped-id' })
    expect(stdout).toBe('(no results)\n')
  })

  it('rejects path-traversal objectId from CLI or stdin before cache/API calls', async () => {
    const get = vi.fn()
    vi.mocked(createClient).mockReturnValue({ object: { get } } as any)

    await expect(runLinks('../../etc/passwd', {})).rejects.toMatchObject({ code: ExitCode.CONFIG })
    expect(fetchWithCache).not.toHaveBeenCalled()
    expect(get).not.toHaveBeenCalled()

    vi.spyOn(process, 'stdin', 'get').mockReturnValue(Readable.from([Buffer.from('../secret\tTitle\n')]) as any)
    await expect(runLinks(undefined, {})).rejects.toMatchObject({ code: ExitCode.CONFIG })
    expect(fetchWithCache).not.toHaveBeenCalled()
  })

  it('throws CONFIG error when objectId is omitted on a TTY', async () => {
    vi.spyOn(process, 'stdin', 'get').mockReturnValue({ isTTY: true } as any)

    await expect(runLinks(undefined, {})).rejects.toMatchObject({ code: ExitCode.CONFIG })
  })
})
