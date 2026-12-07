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

// src/commands/links.ts
import { Command } from 'commander'
import { fetchWithCache, TTL } from '../cache.ts'
import { createClient, fetchBacklinks } from '../client.ts'
import { CapacitiesError, ExitCode, handleApiError } from '../errors.ts'
import { parsePipedId, type ListRow } from '../list-format.ts'
import { printJson, printTable, readStdin, type CommandOptions } from '../output.ts'
import { resolveSpace } from './_space.ts'
import { walkPages } from './list.ts'

export type OutgoingLink = { id: string; source: string; label?: string }
export type LinksOptions = CommandOptions & { incoming?: boolean; outgoing?: boolean }

type RawToken = {
  type?: string
  text?: string
  entityId?: string
  url?: string
}

type RawBlock = {
  type?: string
  entityId?: string | null
  tokens?: RawToken[]
  blocks?: RawBlock[]
  columns?: RawBlock[][]
}

type RawProperty = {
  type?: string
  entity?: { id: string }[]
  richText?: { value?: RawToken[] }
}

export type RawObject = {
  properties?: Record<string, RawProperty>
  blocks?: Record<string, RawBlock[]>
}

function sanitizeText(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
}

type AddLink = (id: string | null | undefined, source: string, label?: string) => void

function collectTokenLinks(tokens: RawToken[] | undefined, source: string, add: AddLink): void {
  for (const token of tokens ?? []) {
    if (token?.type === 'LinkToken' && token.entityId) {
      add(token.entityId, source, token.text)
    }
  }
}

function walkBlocks(blocks: RawBlock[] | undefined, add: AddLink): void {
  if (!Array.isArray(blocks)) return
  for (const block of blocks) {
    if (!block) continue
    if (block.type === 'EntityBlock') {
      add(block.entityId, 'block')
    } else if (block.type === 'TextBlock') {
      collectTokenLinks(block.tokens, 'inline', add)
      walkBlocks(block.blocks, add)
    } else if (block.type === 'GroupBlock') {
      walkBlocks(block.blocks, add)
    } else if (block.type === 'GridBlock') {
      for (const col of block.columns ?? []) walkBlocks(col, add)
    }
  }
}

export function extractOutgoingLinks(obj: RawObject, selfId: string): OutgoingLink[] {
  const seen = new Map<string, OutgoingLink>()

  const add: AddLink = (id, source, label) => {
    if (!id || id === selfId) return
    const key = `${id}\0${source}`
    const cleanLabel = label ? sanitizeText(label).trim() : ''
    const existing = seen.get(key)
    if (existing) {
      if (!existing.label && cleanLabel) existing.label = cleanLabel
      return
    }
    seen.set(key, cleanLabel ? { id, source, label: cleanLabel } : { id, source })
  }

  for (const [propKey, prop] of Object.entries(obj.properties ?? {})) {
    if (!prop) continue
    if (prop.type === 'entity' && Array.isArray(prop.entity)) {
      for (const target of prop.entity) add(target?.id, `property:${propKey}`)
    } else if (prop.type === 'richText') {
      collectTokenLinks(prop.richText?.value, `property:${propKey}`, add)
    }
  }

  for (const group of Object.values(obj.blocks ?? {})) {
    walkBlocks(group, add)
  }

  return Array.from(seen.values())
}

async function resolveObjectId(objectId: string | undefined): Promise<string> {
  if (objectId !== undefined) return objectId
  if (process.stdin.isTTY) {
    throw new CapacitiesError(ExitCode.CONFIG, 'object id is missing')
  }
  return parsePipedId(await readStdin())
}

export async function runLinks(objectId: string | undefined, opts: LinksOptions): Promise<void> {
  const id = await resolveObjectId(objectId)
  const space = await resolveSpace(opts.space)
  const wantIncoming = Boolean(opts.incoming) || !opts.outgoing
  const wantOutgoing = Boolean(opts.outgoing) || !opts.incoming
  let client: ReturnType<typeof createClient> | undefined
  const getClient = () => (client ??= createClient(space))

  const [incoming, outgoing] = await Promise.all([
    wantIncoming
      ? fetchWithCache<ListRow[]>(space.name, `links/incoming/${id}.json`, TTL.SEARCH, () =>
          walkPages((cursor) =>
            fetchBacklinks(getClient(), space, cursor ? { objectId: id, cursor } : { objectId: id })
          )
        )
      : Promise.resolve(undefined),
    wantOutgoing
      ? fetchWithCache<RawObject>(
          space.name,
          `object-raw/${id}.json`,
          TTL.OBJECT,
          () => getClient().object.get({ id }) as Promise<RawObject>
        ).then((obj) => extractOutgoingLinks(obj, id))
      : Promise.resolve(undefined),
  ])

  if (opts.json) {
    printJson(
      {
        objectId: id,
        ...(incoming !== undefined ? { incoming } : {}),
        ...(outgoing !== undefined ? { outgoing } : {}),
      },
      opts
    )
    return
  }

  const rows: Record<string, string>[] = [
    ...(incoming ?? []).map((r) => ({
      direction: 'incoming',
      id: r.id,
      'title / label': sanitizeText(r.title),
      source: 'backlink',
    })),
    ...(outgoing ?? []).map((r) => ({
      direction: 'outgoing',
      id: r.id,
      'title / label': r.label ?? '',
      source: r.source,
    })),
  ]
  printTable(rows, opts)
}

export function registerLinks(program: Command): void {
  program
    .command('links [objectId]')
    .description('List incoming backlinks and outgoing links for an object. Omit the id to read one piped list line.')
    .option('--incoming', 'list incoming backlinks only')
    .option('--outgoing', 'list outgoing links only')
    .action(async (objectId: string | undefined, cmdOpts: { incoming?: boolean; outgoing?: boolean }) => {
      const globalOpts = program.opts() as CommandOptions
      await runLinks(objectId, { ...globalOpts, ...cmdOpts }).catch(handleApiError)
    })
}
