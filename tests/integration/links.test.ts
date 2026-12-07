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

// tests/integration/links.test.ts
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import OpenAPIBackend from 'openapi-backend'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { server, runCLI, http, HttpResponse } from './helpers.ts'

const spec = JSON.parse(fs.readFileSync(new URL('../fixtures/openapi.json', import.meta.url), 'utf8'))
const api = new OpenAPIBackend({
  strict: true,
  customizeAjv: (ajv) => {
    ajv.addFormat('uuid', /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i)
    return ajv
  },
  definition: {
    openapi: spec.openapi,
    info: spec.info,
    paths: { '/objects/backlinks': spec.paths['/objects/backlinks'] },
    components: { parameters: spec.components.parameters, responses: spec.components.responses },
  },
})

const OBJ_ID = '5cd11f44-88f9-448b-9875-af8ff1a5b2b9'
const BACKLINK_1 = '11111111-2222-4333-8444-555555555555'
const BACKLINK_2 = '22222222-3333-4444-8555-666666666666'
const OUTGOING_1 = '66666666-7777-4888-8999-aaaaaaaaaaaa'
const TAG_1 = '77777777-8888-4999-8aaa-bbbbbbbbbbbb'

let tmpDir: string

beforeAll(async () => {
  await api.init()
  server.listen({ onUnhandledRequest: 'error' })
})
beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-links-integration-'))
})
afterEach(() => {
  server.resetHandlers()
  fs.rmSync(tmpDir, { recursive: true, force: true })
})
afterAll(() => server.close())

describe('capacities links (integration)', () => {
  it('fetches paginated incoming backlinks and outgoing links, validates OpenAPI, caches, and supports flags', async () => {
    const backlinkReqs: URL[] = []
    let objectReqs = 0

    server.use(
      http.get('https://api.capacities.io/objects/backlinks', ({ request }) => {
        const url = new URL(request.url)
        backlinkReqs.push(url)
        return HttpResponse.json(
          url.searchParams.has('cursor')
            ? {
                results: [{ id: BACKLINK_2, structureId: 'RootPage', title: 'Project Notes' }],
                nextCursor: null,
                hasMore: false,
              }
            : {
                results: [{ id: BACKLINK_1, structureId: 'RootDailyNote', title: 'Daily Note 2026-12' }],
                nextCursor: BACKLINK_2,
                hasMore: true,
              }
        )
      }),
      http.get('https://api.capacities.io/object', () => {
        objectReqs++
        return HttpResponse.json({
          id: OBJ_ID,
          structureId: 'RootPage',
          collections: [],
          properties: {
            tags: { type: 'entity', entity: [{ id: TAG_1 }] },
          },
          blocks: {
            content: [
              {
                id: 'blk-1',
                type: 'TextBlock',
                tokens: [{ type: 'LinkToken', text: 'Tailscale', entityId: OUTGOING_1 }],
              },
            ],
          },
        })
      })
    )

    const env = {
      CAPACITIES_TOKEN: 'cap-api-test',
      CAPACITIES_SPACE: 'personal',
      CAPACITIES_CONFIG: path.join(tmpDir, 'config.toml'),
      CAPACITIES_CACHE_DIR: tmpDir,
    }

    const both = await runCLI(['links', OBJ_ID, '--json'], env)
    expect(both.exitCode).toBe(0)
    expect(JSON.parse(both.stdout)).toEqual({
      objectId: OBJ_ID,
      incoming: [
        { id: BACKLINK_1, structureId: 'RootDailyNote', title: 'Daily Note 2026-12' },
        { id: BACKLINK_2, structureId: 'RootPage', title: 'Project Notes' },
      ],
      outgoing: [
        { id: TAG_1, source: 'property:tags' },
        { id: OUTGOING_1, source: 'inline', label: 'Tailscale' },
      ],
    })

    expect(backlinkReqs).toHaveLength(2)
    expect(objectReqs).toBe(1)
    for (const url of backlinkReqs) {
      expect(Object.fromEntries(url.searchParams)).toMatchObject({ id: OBJ_ID, pageSize: '100' })
      expect(
        api.validateRequest({ method: 'GET', path: '/objects/backlinks', query: Object.fromEntries(url.searchParams) })
          .valid
      ).toBe(true)
    }

    // Second run serves from cache (zero new HTTP calls)
    const table = await runCLI(['links', OBJ_ID], env)
    expect(table.exitCode).toBe(0)
    expect(table.stdout).toContain('incoming')
    expect(table.stdout).toContain('Daily Note 2026-12')
    expect(table.stdout).toContain('outgoing')
    expect(table.stdout).toContain('Tailscale')
    expect(backlinkReqs).toHaveLength(2)
    expect(objectReqs).toBe(1)

    // --incoming omits outgoing; --outgoing omits incoming
    const incOnly = await runCLI(['links', OBJ_ID, '--incoming', '--json'], env)
    expect(Object.keys(JSON.parse(incOnly.stdout))).toEqual(['objectId', 'incoming'])

    const outOnly = await runCLI(['links', OBJ_ID, '--outgoing', '--json'], env)
    expect(Object.keys(JSON.parse(outOnly.stdout))).toEqual(['objectId', 'outgoing'])
  })
})
