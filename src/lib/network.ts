import type {
  BookData,
  Character,
  CharacterRelation,
  Membership,
  Organization,
  OrganizationType,
  RelationDirection,
  RelationKind,
} from '../types'

/** 关系网布局只需要这些结构；用于避免把整本书正文送进 Worker。 */
export type NetworkLayoutBook = Pick<
  BookData,
  'characters' | 'organizations' | 'memberships' | 'characterRelations'
> & {
  volumes: { id: string; order: number }[]
}

export function networkLayoutBook(book: NetworkLayoutBook): NetworkLayoutBook {
  return {
    volumes: book.volumes.map((volume) => ({
      id: volume.id,
      order: volume.order,
    })),
    characters: book.characters,
    organizations: book.organizations,
    memberships: book.memberships,
    characterRelations: book.characterRelations,
  }
}

export const ORG_TYPE_LABELS: Record<OrganizationType, string> = {
  country: '国家',
  government: '政府',
  institution: '机构',
  company: '公司',
  association: '协会',
  other: '其他',
}

export const ORG_TYPE_COLORS: Record<OrganizationType, string> = {
  country: '#2f5d62',
  government: '#8a4f3d',
  institution: '#4f6f9a',
  company: '#b07d3a',
  association: '#7d8a6a',
  other: '#6d5a8c',
}

export const RELATION_LABELS: Record<RelationKind, string> = {
  family: '亲属',
  friend: '朋友',
  colleague: '同事',
  superior: '上下级',
  rival: '敌对',
  lover: '恋人',
  mentor: '师徒',
  partner: '合作',
  other: '其他',
}

export const RELATION_COLORS: Record<RelationKind, string> = {
  family: '#9a5b74',
  friend: '#4f7cac',
  colleague: '#7d8a6a',
  superior: '#8a4f3d',
  rival: '#a05a3a',
  lover: '#9a5b74',
  mentor: '#6d5a8c',
  partner: '#4f7a5f',
  other: '#8b8175',
}

export const DIRECTION_LABELS: Record<RelationDirection, string> = {
  'one-way': '单向',
  'two-way': '双向',
}

export function volumeOrder(book: NetworkLayoutBook, volumeId: string): number {
  return book.volumes.findIndex((volume) => volume.id === volumeId)
}

export function isActiveAt(
  book: NetworkLayoutBook,
  link: { fromVolumeId: string; toVolumeId?: string },
  volumeId: string,
): boolean {
  const current = volumeOrder(book, volumeId)
  const from = volumeOrder(book, link.fromVolumeId)
  if (current < 0 || from < 0 || from > current) return false
  if (!link.toVolumeId) return true
  const to = volumeOrder(book, link.toVolumeId)
  return to < 0 ? true : current <= to
}

export function activeMemberships(
  book: NetworkLayoutBook,
  volumeId: string,
): Membership[] {
  return book.memberships.filter((membership) =>
    isActiveAt(book, membership, volumeId),
  )
}

export function activeRelations(
  book: NetworkLayoutBook,
  volumeId: string,
): CharacterRelation[] {
  return book.characterRelations.filter((relation) =>
    isActiveAt(book, relation, volumeId),
  )
}

export interface OrgSetRelations {
  contains: Organization[]
  containedBy: Organization[]
  equal: Organization[]
  overlaps: { organization: Organization; shared: number }[]
}

export interface OrgMemberSet {
  organization: Organization
  memberIds: Set<string>
}

export function organizationMemberSets(
  book: NetworkLayoutBook,
  volumeId: string,
): OrgMemberSet[] {
  const byOrg = new Map<string, Set<string>>()
  for (const membership of activeMemberships(book, volumeId)) {
    let set = byOrg.get(membership.organizationId)
    if (!set) {
      set = new Set()
      byOrg.set(membership.organizationId, set)
    }
    set.add(membership.characterId)
  }
  return book.organizations
    .map((organization) => ({
      organization,
      memberIds: byOrg.get(organization.id) ?? new Set<string>(),
    }))
    .filter((item) => item.memberIds.size > 0)
}

function isSubset(a: Set<string>, b: Set<string>): boolean {
  if (a.size > b.size) return false
  for (const id of a) if (!b.has(id)) return false
  return true
}

export function organizationSetRelations(
  book: NetworkLayoutBook,
  orgId: string,
  volumeId: string,
): OrgSetRelations {
  const sets = organizationMemberSets(book, volumeId)
  const own = sets.find((item) => item.organization.id === orgId)
  const result: OrgSetRelations = {
    contains: [],
    containedBy: [],
    equal: [],
    overlaps: [],
  }
  if (!own) return result
  for (const other of sets) {
    if (other.organization.id === orgId) continue
    const a = own.memberIds
    const b = other.memberIds
    if (a.size === b.size && isSubset(a, b)) {
      result.equal.push(other.organization)
      continue
    }
    if (isSubset(a, b)) {
      result.containedBy.push(other.organization)
      continue
    }
    if (isSubset(b, a)) {
      result.contains.push(other.organization)
      continue
    }
    let shared = 0
    for (const id of a) if (b.has(id)) shared += 1
    if (shared > 0) {
      result.overlaps.push({ organization: other.organization, shared })
    }
  }
  return result
}

export interface NetworkChanges {
  addedMemberships: Membership[]
  removedMemberships: Membership[]
  addedRelations: CharacterRelation[]
  removedRelations: CharacterRelation[]
}

export function networkChanges(
  book: NetworkLayoutBook,
  volumeId: string,
): NetworkChanges {
  const currentOrder = volumeOrder(book, volumeId)
  const previous =
    currentOrder > 0 ? book.volumes[currentOrder - 1] : undefined
  const result: NetworkChanges = {
    addedMemberships: [],
    removedMemberships: [],
    addedRelations: [],
    removedRelations: [],
  }
  if (!previous) return result
  for (const membership of book.memberships) {
    const now = isActiveAt(book, membership, volumeId)
    const before = isActiveAt(book, membership, previous.id)
    if (now && membership.fromVolumeId === volumeId) {
      result.addedMemberships.push(membership)
    }
    if (before && !now) result.removedMemberships.push(membership)
  }
  for (const relation of book.characterRelations) {
    const now = isActiveAt(book, relation, volumeId)
    const before = isActiveAt(book, relation, previous.id)
    if (now && relation.fromVolumeId === volumeId) {
      result.addedRelations.push(relation)
    }
    if (before && !now) result.removedRelations.push(relation)
  }
  return result
}

// ---------- graph layout ----------

export interface OrgCircle {
  organization: Organization
  memberIds: string[]
  cx: number
  cy: number
  r: number
  color: string
  equalRank: number
}

export interface PersonPoint {
  character: Character
  x: number
  y: number
  orgIds: string[]
}

export interface RelationEdge {
  relation: CharacterRelation
  from: PersonPoint
  to: PersonPoint
}

export interface NetworkLayout {
  width: number
  height: number
  circles: OrgCircle[]
  points: PersonPoint[]
  relations: RelationEdge[]
  warnings: string[]
}

const WIDTH = 1000
const HEIGHT = 680
const CENTER_X = WIDTH / 2
const CENTER_Y = HEIGHT / 2

function setSignature(ids: Set<string>): string {
  return [...ids].sort().join('|')
}

function dist(ax: number, ay: number, bx: number, by: number): number {
  return Math.hypot(ax - bx, ay - by)
}

function moveToward(
  a: OrgCircle,
  b: OrgCircle,
  amount: number,
): void {
  const d = dist(a.cx, a.cy, b.cx, b.cy)
  if (d < 0.001) {
    a.cx += amount
    a.cy += amount
    return
  }
  const ux = (b.cx - a.cx) / d
  const uy = (b.cy - a.cy) / d
  a.cx += ux * amount
  a.cy += uy * amount
}

function moveApart(a: OrgCircle, b: OrgCircle, amount: number): void {
  const d = dist(a.cx, a.cy, b.cx, b.cy)
  if (d < 0.001) {
    a.cx -= amount
    b.cx += amount
    return
  }
  const ux = (a.cx - b.cx) / d
  const uy = (a.cy - b.cy) / d
  a.cx += ux * amount * 0.5
  a.cy += uy * amount * 0.5
  b.cx -= ux * amount * 0.5
  b.cy -= uy * amount * 0.5
}

function clampCircle(circle: OrgCircle): void {
  circle.cx = Math.max(circle.r + 12, Math.min(WIDTH - circle.r - 12, circle.cx))
  circle.cy = Math.max(circle.r + 12, Math.min(HEIGHT - circle.r - 12, circle.cy))
}

/**
 * 松弛之后做一次“包含关系投影”：成员集是真子集的圈必须完全落在所有超集圈内。
 * 优先保留当前半径与位置；放不下时选择最接近当前位置的可行点，仍放不下才缩小。
 */
function normalizeNesting(circles: OrgCircle[]): void {
  const sets = new Map(
    circles.map((circle) => [circle.organization.id, new Set(circle.memberIds)]),
  )
  const ordered = [...circles].sort(
    (a, b) => b.memberIds.length - a.memberIds.length,
  )

  for (const child of ordered) {
    const childSet = sets.get(child.organization.id)!
    const parents = circles.filter((other) => {
      if (other === child) return false
      const parentSet = sets.get(other.organization.id)!
      return (
        parentSet.size > childSet.size && isSubset(childSet, parentSet)
      )
    })
    if (parents.length === 0) continue

    const need = child.r
    const margin = 4
    let bestFeasible: {
      x: number
      y: number
      distance: number
    } | null = null
    let bestFallback: {
      x: number
      y: number
      allowed: number
      distance: number
    } | null = null

    for (let x = 16; x <= WIDTH - 16; x += 5) {
      for (let y = 16; y <= HEIGHT - 16; y += 5) {
        let allowed = need
        for (const parent of parents) {
          allowed = Math.min(
            allowed,
            parent.r - dist(x, y, parent.cx, parent.cy) - margin,
          )
        }
        const away = dist(x, y, child.cx, child.cy)
        if (allowed >= need - 0.01) {
          if (!bestFeasible || away < bestFeasible.distance) {
            bestFeasible = { x, y, distance: away }
          }
        } else if (
          !bestFallback ||
          allowed > bestFallback.allowed + 0.01 ||
          (Math.abs(allowed - bestFallback.allowed) <= 0.01 &&
            away < bestFallback.distance)
        ) {
          bestFallback = { x, y, allowed, distance: away }
        }
      }
    }

    if (bestFeasible) {
      child.cx = bestFeasible.x
      child.cy = bestFeasible.y
    } else if (bestFallback) {
      child.cx = bestFallback.x
      child.cy = bestFallback.y
      child.r = Math.max(16, bestFallback.allowed)
    }
    clampCircle(child)
  }
}

export function buildNetworkLayout(
  book: NetworkLayoutBook,
  volumeId: string,
): NetworkLayout {
  const memberships = activeMemberships(book, volumeId)
  const relations = activeRelations(book, volumeId)
  const sets = organizationMemberSets(book, volumeId)
  const warnings: string[] = []

  const signatureGroups = new Map<string, OrgMemberSet[]>()
  for (const item of sets) {
    const sig = setSignature(item.memberIds)
    const group = signatureGroups.get(sig) ?? []
    group.push(item)
    signatureGroups.set(sig, group)
  }
  const equalRank = new Map<string, number>()
  for (const group of signatureGroups.values()) {
    if (group.length < 2) continue
    group
      .slice()
      .sort((a, b) => a.organization.name.localeCompare(b.organization.name))
      .forEach((item, index) => equalRank.set(item.organization.id, index))
  }

  const ordered = [...sets].sort(
    (a, b) =>
      b.memberIds.size - a.memberIds.size ||
      a.organization.name.localeCompare(b.organization.name),
  )

  const circles: OrgCircle[] = ordered.map((item, index) => {
    const rank = equalRank.get(item.organization.id) ?? 0
    const base = 42 + item.memberIds.size * 13
    const r = base * Math.pow(0.9, rank)
    const angle = (index / Math.max(ordered.length, 1)) * Math.PI * 2 - Math.PI / 2
    return {
      organization: item.organization,
      memberIds: [...item.memberIds],
      cx: CENTER_X + Math.cos(angle) * 235,
      cy: CENTER_Y + Math.sin(angle) * 205,
      r,
      color: ORG_TYPE_COLORS[item.organization.type],
      equalRank: rank,
    }
  })

  const byId = new Map(circles.map((circle) => [circle.organization.id, circle]))
  const setById = new Map(
    sets.map((item) => [item.organization.id, item.memberIds]),
  )

  // Shrink nested circles before relaxation.
  for (const outer of circles) {
    for (const inner of circles) {
      if (outer === inner) continue
      const a = setById.get(inner.organization.id)!
      const b = setById.get(outer.organization.id)!
      if (isSubset(a, b) && a.size < b.size) {
        inner.r = Math.min(inner.r, outer.r * 0.62)
      }
    }
  }

  for (let iteration = 0; iteration < 320; iteration += 1) {
    for (let i = 0; i < circles.length; i += 1) {
      for (let j = i + 1; j < circles.length; j += 1) {
        const a = circles[i]
        const b = circles[j]
        const sa = setById.get(a.organization.id)!
        const sb = setById.get(b.organization.id)!
        const aSubB = isSubset(sa, sb)
        const bSubA = isSubset(sb, sa)
        const equal = aSubB && bSubA
        const d = dist(a.cx, a.cy, b.cx, b.cy)

        if (equal) {
          const outer = a.equalRank <= b.equalRank ? a : b
          const inner = outer === a ? b : a
          const maxDist = Math.max(0, outer.r - inner.r - 4)
          if (d > maxDist) moveToward(inner, outer, (d - maxDist) * 0.45)
          continue
        }

        if (aSubB) {
          const maxDist = Math.max(0, b.r - a.r - 4)
          if (d > maxDist) moveToward(a, b, (d - maxDist) * 0.45)
          continue
        }
        if (bSubA) {
          const maxDist = Math.max(0, a.r - b.r - 4)
          if (d > maxDist) moveToward(b, a, (d - maxDist) * 0.45)
          continue
        }

        let shared = 0
        for (const id of sa) if (sb.has(id)) shared += 1
        if (shared > 0) {
          const minDist = Math.abs(a.r - b.r) + 14
          const target = Math.min(
            a.r + b.r - 18,
            Math.max(minDist, Math.min(a.r, b.r) * 0.82),
          )
          if (d > target) {
            moveToward(a, b, (d - target) * 0.2)
            moveToward(b, a, (d - target) * 0.2)
          } else if (d < minDist) {
            moveApart(a, b, (minDist - d) * 0.45)
          }
        } else {
          const minDist = a.r + b.r + 8
          if (d < minDist) moveApart(a, b, (minDist - d) * 0.4)
        }
      }
    }
    for (const circle of circles) {
      circle.cx += (CENTER_X - circle.cx) * 0.008
      circle.cy += (CENTER_Y - circle.cy) * 0.008
      clampCircle(circle)
    }
  }

  normalizeNesting(circles)

  const memberOrgIds = new Map<string, string[]>()
  for (const membership of memberships) {
    const list = memberOrgIds.get(membership.characterId) ?? []
    if (!list.includes(membership.organizationId)) {
      list.push(membership.organizationId)
    }
    memberOrgIds.set(membership.characterId, list)
  }

  const characters = [...book.characters].sort((a, b) => {
    const ca = memberOrgIds.get(a.id)?.length ?? 0
    const cb = memberOrgIds.get(b.id)?.length ?? 0
    return cb - ca || a.name.localeCompare(b.name)
  })

  const points: PersonPoint[] = []
  const placed: { x: number; y: number }[] = []
  const step = 10

  for (const character of characters) {
    const orgIds = memberOrgIds.get(character.id) ?? []
    const memberCircles = orgIds
      .map((id) => byId.get(id))
      .filter((circle): circle is OrgCircle => Boolean(circle))
    const nonMemberCircles = circles.filter(
      (circle) => !orgIds.includes(circle.organization.id),
    )
    let best = { x: CENTER_X, y: CENTER_Y, penalty: Number.POSITIVE_INFINITY }

    for (let x = 24; x <= WIDTH - 24; x += step) {
      for (let y = 24; y <= HEIGHT - 24; y += step) {
        let penalty = 0
        let sumX = 0
        let sumY = 0
        for (const circle of memberCircles) {
          const d = dist(x, y, circle.cx, circle.cy)
          if (d > circle.r - 4) penalty += 1_000_000
          sumX += circle.cx
          sumY += circle.cy
        }
        for (const circle of nonMemberCircles) {
          const d = dist(x, y, circle.cx, circle.cy)
          if (d < circle.r + 4) penalty += 1_000_000
        }
        if (memberCircles.length > 0) {
          const centerX = sumX / memberCircles.length
          const centerY = sumY / memberCircles.length
          penalty += dist(x, y, centerX, centerY) * 0.02
        }
        for (const point of placed) {
          const d = dist(x, y, point.x, point.y)
          if (d < 56) penalty += (56 - d) * 120
        }
        if (penalty < best.penalty) {
          best = { x, y, penalty }
        }
      }
    }

    if (best.penalty >= 1_000_000) {
      warnings.push(`${character.name} 的组织圈关系只能近似摆放`)
    }
    const point: PersonPoint = {
      character,
      x: best.x,
      y: best.y,
      orgIds,
    }
    points.push(point)
    placed.push({ x: best.x, y: best.y })
  }

  const pointByChar = new Map(points.map((point) => [point.character.id, point]))
  const edges: RelationEdge[] = []
  for (const relation of relations) {
    const from = pointByChar.get(relation.fromCharacterId)
    const to = pointByChar.get(relation.toCharacterId)
    if (from && to) edges.push({ relation, from, to })
  }

  return {
    width: WIDTH,
    height: HEIGHT,
    circles,
    points,
    relations: edges,
    warnings,
  }
}

export function characterName(
  book: NetworkLayoutBook,
  characterId: string,
): string {
  return book.characters.find((c) => c.id === characterId)?.name ?? '已删除人物'
}

export function organizationName(
  book: NetworkLayoutBook,
  organizationId: string,
): string {
  return (
    book.organizations.find((o) => o.id === organizationId)?.name ??
    '已删除组织'
  )
}