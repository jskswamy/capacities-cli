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

// tests/integration/tags.test.ts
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
    paths: { '/objects/structure': spec.paths['/objects/structure'] },
    components: { parameters: spec.components.parameters, responses: spec.components.responses },
  },
})

const TAG_1 = '5cd11f44-88f9-448b-9875-af8ff1a5b2b9'
const TAG_2 = '7d2e7f8a-4c3b-4e1d-9f0a-123456789abc'
const ROWS = [
  { id: TAG_1, structureId: 'RootTag', title: 'ai' },
  { id: TAG_2, structureId: 'RootTag', title: 'homelab' },
]

let tmpDir: string

beforeAll(async () => {
  await api.init()
  server.listen({ onUnhandledRequest: 'error' })
})
beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-tags-integration-'))
})
afterEach(() => {
  server.resetHandlers()
  fs.rmSync(tmpDir, { recursive: true, force: true })
})
afterAll(() => server.close())

describe('capacities tags (integration)', () => {
  it('paginates RootTag objects, validates against OpenAPI, caches, and prints table + JSON', async () => {
    const requests: URL[] = []
    server.use(
      http.get('https://api.capacities.io/objects/structure', ({ request }) => {
        const url = new URL(request.url)
        requests.push(url)
        return HttpResponse.json(
          url.searchParams.has('cursor')
            ? { results: [ROWS[1]], nextCursor: null, hasMore: false }
            : { results: [ROWS[0]], nextCursor: TAG_2, hasMore: true }
        )
      })
    )

    const env = {
      CAPACITIES_TOKEN: 'cap-api-test',
      CAPACITIES_SPACE: 'personal',
      CAPACITIES_CONFIG: path.join(tmpDir, 'config.toml'),
      CAPACITIES_CACHE_DIR: tmpDir,
    }

    const jsonRes = await runCLI(['tags', '--json'], env)
    expect(jsonRes.exitCode).toBe(0)
    expect(JSON.parse(jsonRes.stdout)).toEqual({ results: ROWS })
    expect(requests).toHaveLength(2)
    for (const url of requests) {
      expect(Object.fromEntries(url.searchParams)).toMatchObject({ id: 'RootTag', pageSize: '100' })
      expect(
        api.validateRequest({ method: 'GET', path: '/objects/structure', query: Object.fromEntries(url.searchParams) })
          .valid
      ).toBe(true)
    }

    const tableRes = await runCLI(['tags'], env)
    expect(tableRes.exitCode).toBe(0)
    expect(tableRes.stdout).toContain('ai')
    expect(tableRes.stdout).toContain(TAG_1)
    expect(tableRes.stdout).toContain('homelab')
    expect(tableRes.stdout).toContain(TAG_2)
    expect(requests).toHaveLength(2)
  })
})
