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

// tests/unit/client.test.ts
import { describe, it, expect, vi, afterEach } from 'vitest'
import { fetchBacklinks, replaceBody } from '../../src/client.ts'
import type { ResolvedSpace } from '../../src/config.ts'

function fakeClient(
  oldBlockIds: string[],
  deleteImpl: (blockId: string) => Promise<void>,
  // blocks is keyed by the structure's content property id (e.g. a UUID), not the
  // literal string "content" — see regression test below
  blocksKey = 'cdde4a50-df94-40f3-944a-d0b7034f13d5'
) {
  const calls: string[] = []
  return {
    client: {
      object: { get: vi.fn().mockResolvedValue({ blocks: { [blocksKey]: oldBlockIds.map((id) => ({ id })) } }) },
      blocks: {
        append: vi.fn().mockImplementation(async () => {
          calls.push('append')
          return {}
        }),
        block: {
          delete: vi.fn().mockImplementation(async ({ blockId }: { blockId: string }) => {
            calls.push(`delete:${blockId}`)
            await deleteImpl(blockId)
          }),
        },
      },
    } as any,
    calls,
  }
}

describe('replaceBody', () => {
  it('appends new content before deleting any old block', async () => {
    const { client, calls } = fakeClient(['b1', 'b2'], async () => {})
    await replaceBody(client, 'obj-1', '# New body')
    expect(calls).toEqual(['append', 'delete:b1', 'delete:b2'])
  })

  it('leaves the object untouched and propagates the error when append fails', async () => {
    const { client } = fakeClient(['b1'], async () => {})
    client.blocks.append.mockRejectedValue(new Error('network error'))
    await expect(replaceBody(client, 'obj-1', '# New body')).rejects.toThrow('network error')
    expect(client.blocks.block.delete).not.toHaveBeenCalled()
  })

  it('reports exactly the old blocks that failed to delete, without losing content', async () => {
    const { client } = fakeClient(['b1', 'b2', 'b3'], async (blockId) => {
      if (blockId === 'b2') throw new Error('boom')
    })
    await expect(replaceBody(client, 'obj-1', '# New body')).rejects.toThrow('b2')
    // all three deletes were attempted — one failure doesn't abort the cleanup of the others
    expect(client.blocks.block.delete).toHaveBeenCalledTimes(3)
  })

  it('does nothing to delete when the object had no existing blocks', async () => {
    const { client } = fakeClient([], async () => {})
    await replaceBody(client, 'obj-1', '# New body')
    expect(client.blocks.block.delete).not.toHaveBeenCalled()
  })

  // Regression test: blocks come back keyed by the structure's content property id
  // (a UUID that varies per structure), not the literal string "content" as the API
  // docs example implies. An earlier implementation read `blocks.content` directly,
  // silently found nothing, and appended without ever deleting the old blocks.
  it('deletes old blocks regardless of which property key they are grouped under', async () => {
    const client = {
      object: {
        get: vi.fn().mockResolvedValue({
          blocks: {
            'cdde4a50-df94-40f3-944a-d0b7034f13d5': [{ id: 'b1' }, { id: 'b2' }],
          },
        }),
      },
      blocks: {
        append: vi.fn().mockResolvedValue({}),
        block: { delete: vi.fn().mockResolvedValue({}) },
      },
    } as any
    await replaceBody(client, 'obj-1', '# New body')
    expect(client.blocks.block.delete).toHaveBeenCalledWith({ objectId: 'obj-1', blockId: 'b1' })
    expect(client.blocks.block.delete).toHaveBeenCalledWith({ objectId: 'obj-1', blockId: 'b2' })
  })
})

describe('fetchBacklinks', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  const apiTokenSpace: ResolvedSpace = {
    name: 'personal',
    authType: 'api_token',
    apiToken: 'cap-api-secret',
  }

  it('sends GET /objects/backlinks with id, pageSize, cursor and Bearer token', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ results: [], nextCursor: null, hasMore: false }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    )
    const client = { objects: {}, space: { get: vi.fn() } } as any

    const page = await fetchBacklinks(client, apiTokenSpace, {
      objectId: 'obj-1',
      cursor: 'cur-1',
      pageSize: 50,
    })

    expect(page).toEqual({ results: [], nextCursor: null, hasMore: false })
    expect(fetchSpy).toHaveBeenCalledWith(
      'https://api.capacities.io/objects/backlinks?id=obj-1&pageSize=50&cursor=cur-1',
      expect.objectContaining({
        method: 'GET',
        headers: expect.objectContaining({ Authorization: 'Bearer cap-api-secret' }),
      })
    )
  })

  it('does not refresh a valid OAuth token whose Unix-seconds expiresAt is >60s away', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(
        new Response(JSON.stringify({ results: [], nextCursor: null, hasMore: false }), { status: 200 })
      )
    const futureSec = Math.floor(Date.now() / 1000) + 3600
    const oauthSpace: ResolvedSpace = {
      name: 'work',
      authType: 'oauth',
      accessToken: 'valid-token',
      refreshToken: 'refresh-1',
      expiresAt: futureSec,
    }
    const client = {
      objects: {},
      oauthTokens: { accessToken: 'valid-token', expiresAt: futureSec },
      oauthManager: { isNearExpiry: vi.fn().mockReturnValue(false), refresh: vi.fn() },
      space: { get: vi.fn() },
    } as any

    await fetchBacklinks(client, oauthSpace, { objectId: 'obj-1' })

    expect(client.oauthManager.refresh).not.toHaveBeenCalled()
    expect(client.space.get).not.toHaveBeenCalled()
    expect(fetchSpy).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: 'Bearer valid-token' }),
      })
    )
  })

  it('refreshes OAuth token via oauthManager when near expiry', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(
        new Response(JSON.stringify({ results: [], nextCursor: null, hasMore: false }), { status: 200 })
      )
    const nearSec = Math.floor(Date.now() / 1000) + 10
    const oauthSpace: ResolvedSpace = {
      name: 'work',
      authType: 'oauth',
      accessToken: 'stale-token',
      refreshToken: 'refresh-1',
      expiresAt: nearSec,
    }
    const client = {
      objects: {},
      oauthTokens: { accessToken: 'stale-token', expiresAt: nearSec },
      oauthManager: {
        isNearExpiry: vi.fn().mockReturnValue(true),
        refresh: vi.fn().mockImplementation(async () => {
          client.oauthTokens = {
            accessToken: 'fresh-token',
            expiresAt: Math.floor(Date.now() / 1000) + 3600,
          }
        }),
      },
      space: { get: vi.fn() },
    } as any

    await fetchBacklinks(client, oauthSpace, { objectId: 'obj-1' })

    expect(client.oauthManager.refresh).toHaveBeenCalledTimes(1)
    expect(client.space.get).not.toHaveBeenCalled()
    expect(fetchSpy).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: 'Bearer fresh-token' }),
      })
    )
  })

  it('retries once on 401 for OAuth spaces via oauthManager.refresh()', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(null, { status: 401, statusText: 'Unauthorized' }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            results: [{ id: 'a', structureId: 'RootPage', title: 'A' }],
            nextCursor: null,
            hasMore: false,
          }),
          { status: 200 }
        )
      )
    const futureSec = Math.floor(Date.now() / 1000) + 3600
    const oauthSpace: ResolvedSpace = {
      name: 'work',
      authType: 'oauth',
      accessToken: 'expired-token',
      refreshToken: 'refresh-1',
      expiresAt: futureSec,
    }
    const client = {
      objects: {},
      oauthTokens: { accessToken: 'expired-token', expiresAt: futureSec },
      oauthManager: {
        isNearExpiry: vi.fn().mockReturnValue(false),
        refresh: vi.fn().mockImplementation(async () => {
          client.oauthTokens = { accessToken: 'retried-token', expiresAt: futureSec }
        }),
      },
      space: { get: vi.fn() },
    } as any

    const page = await fetchBacklinks(client, oauthSpace, { objectId: 'obj-1' })

    expect(page.results).toHaveLength(1)
    expect(client.oauthManager.refresh).toHaveBeenCalledTimes(1)
    expect(client.space.get).not.toHaveBeenCalled()
    expect(fetchSpy).toHaveBeenCalledTimes(2)
  })

  it('rejects path-traversal objectId before calling fetch', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    const client = { objects: {}, space: { get: vi.fn() } } as any

    await expect(fetchBacklinks(client, apiTokenSpace, { objectId: '../../etc/passwd' })).rejects.toThrow(
      'invalid object id'
    )
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('attaches numeric status and Retry-After on HTTP errors for handleApiError', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(null, { status: 429, statusText: 'Too Many Requests', headers: { 'retry-after': '42' } })
    )
    const client = { objects: {}, space: { get: vi.fn() } } as any

    await expect(fetchBacklinks(client, apiTokenSpace, { objectId: 'obj-1' })).rejects.toMatchObject({
      status: 429,
      message: expect.stringContaining('Retry-After: 42'),
    })
  })
})
