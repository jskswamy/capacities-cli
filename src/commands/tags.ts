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

// src/commands/tags.ts
import { Command } from 'commander'
import { fetchWithCache, TTL } from '../cache.ts'
import { createClient } from '../client.ts'
import { handleApiError } from '../errors.ts'
import { printJson, printTable, type CommandOptions } from '../output.ts'
import { resolveSpace } from './_space.ts'
import { walkPages } from './list.ts'
import type { ListRow } from '../list-format.ts'

export async function runTags(opts: CommandOptions): Promise<void> {
  const space = await resolveSpace(opts.space)
  const rows = await fetchWithCache<ListRow[]>(space.name, 'list/type/RootTag.json', TTL.SEARCH, () => {
    const client = createClient(space)
    return walkPages((cursor) =>
      client.objects.structure(cursor ? { structureId: 'RootTag', cursor } : { structureId: 'RootTag' })
    )
  })
  if (opts.json) {
    printJson({ results: rows }, opts)
    return
  }
  printTable(
    rows.map((r) => ({ title: r.title, id: r.id })),
    opts
  )
}

export function registerTags(program: Command): void {
  program
    .command('tags')
    .description('List all tags in the active space')
    .action(async () => {
      await runTags(program.opts() as CommandOptions).catch(handleApiError)
    })
}
