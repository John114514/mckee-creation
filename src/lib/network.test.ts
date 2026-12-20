import { describe, expect, it } from 'vitest'
import { makeSeed } from '../data/seed'
import {
  activeMemberships,
  activeRelations,
  buildNetworkLayout,
  isActiveAt,
  networkChanges,
  networkLayoutBook,
  organizationSetRelations,
} from './network'

const books = makeSeed()
const mist = books.find((book) => book.id === 'book-mist')!

function circle(layout: ReturnType<typeof buildNetworkLayout>, id: string) {
  return layout.circles.find((item) => item.organization.id === id)!
}

function contains(
  inner: ReturnType<typeof circle>,
  outer: ReturnType<typeof circle>,
) {
  return Math.hypot(inner.cx - outer.cx, inner.cy - outer.cy) + inner.r <= outer.r + 0.75
}

describe('worker layout input', () => {
  it('去掉正文后布局结果保持一致', () => {
    const full = buildNetworkLayout(mist, 'v1')
    const stripped = buildNetworkLayout(networkLayoutBook(mist), 'v1')
    expect(stripped).toEqual(full)
  })
})

describe('time slices', () => {
  it('keeps v1 memberships and relationships in the first volume', () => {
    expect(activeMemberships(mist, 'v1')).toHaveLength(20)
    expect(activeRelations(mist, 'v1')).toHaveLength(7)
  })

  it('moves Shen out of the old police station in v2 and back in v3', () => {
    const policeV2 = activeMemberships(mist, 'v2').filter(
      (membership) => membership.organizationId === 'org-old-police',
    )
    expect(policeV2.some((membership) => membership.characterId === 'c-shen')).toBe(false)
    expect(policeV2.some((membership) => membership.characterId === 'c-zhou')).toBe(true)

    const policeV3 = activeMemberships(mist, 'v3').filter(
      (membership) => membership.organizationId === 'org-old-police',
    )
    expect(policeV3.some((membership) => membership.characterId === 'c-shen')).toBe(true)
  })

  it('treats toVolumeId as inclusive', () => {
    const membership = mist.memberships.find((item) => item.id === 'm-gov-zhou')!
    expect(isActiveAt(mist, membership, 'v1')).toBe(true)
    expect(isActiveAt(mist, membership, 'v2')).toBe(true)
    expect(isActiveAt(mist, membership, 'v3')).toBe(false)
  })

  it('reports v2 changes without mutating history', () => {
    const changes = networkChanges(mist, 'v2')
    expect(changes.removedMemberships.some((item) => item.id === 'm-police-shen-v1')).toBe(true)
    expect(changes.addedRelations.some((item) => item.id === 'r-shen-zhou-v2')).toBe(true)
    expect(activeRelations(mist, 'v1')).toHaveLength(7)
  })
})

describe('network layout', () => {
  it('draws the expected v1/v2/v3 organization counts', () => {
    expect(buildNetworkLayout(mist, 'v1').circles).toHaveLength(8)
    expect(buildNetworkLayout(mist, 'v2').circles).toHaveLength(7)
    expect(buildNetworkLayout(mist, 'v3').circles).toHaveLength(6)
  })

  it('places Shen and Zhou inside the old police circle', () => {
    const layout = buildNetworkLayout(mist, 'v1')
    const police = circle(layout, 'org-old-police')
    for (const characterId of ['c-shen', 'c-zhou']) {
      const point = layout.points.find((item) => item.character.id === characterId)!
      expect(Math.hypot(point.x - police.cx, point.y - police.cy)).toBeLessThanOrEqual(police.r)
    }
  })

  it('nests the old police circle inside government, city and China', () => {
    const layout = buildNetworkLayout(mist, 'v1')
    const police = circle(layout, 'org-old-police')
    for (const parent of ['org-gov', 'org-city', 'org-cn']) {
      expect(contains(police, circle(layout, parent))).toBe(true)
    }
  })

  it('keeps Erin inside US/port/city but outside China', () => {
    const layout = buildNetworkLayout(mist, 'v1')
    const erin = layout.points.find((point) => point.character.id === 'c-erin')!
    for (const orgId of ['org-us', 'org-port', 'org-city']) {
      const org = circle(layout, orgId)
      expect(Math.hypot(erin.x - org.cx, erin.y - org.cy)).toBeLessThanOrEqual(org.r)
    }
    const china = circle(layout, 'org-cn')
    expect(Math.hypot(erin.x - china.cx, erin.y - china.cy)).toBeGreaterThan(china.r)
  })

  it('reports set relations for the sample organizations', () => {
    const police = organizationSetRelations(mist, 'org-old-police', 'v1')
    expect(police.containedBy.map((item) => item.id)).toEqual(
      expect.arrayContaining(['org-gov', 'org-city', 'org-cn']),
    )
    expect(police.contains).toHaveLength(0)
  })
})