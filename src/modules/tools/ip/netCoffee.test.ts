import { describe, expect, it } from 'vitest'
import { sceneRatings, scoreTier, sourceScore } from './netCoffee'

const residential = {
  ip: '72.49.1.1', trust_score: 100, countryCode: 'US', registered_country_code: 'US',
  company_type: 'isp', intelligence: { abuser_score_raw: '0.0001 (Very Low)' },
}

describe('Net.Coffee 原站报告', () => {
  it('将来源的分值和档位原样显示', () => {
    expect(sourceScore({ trust_score: 41 })).toBe(41)
    expect(scoreTier(41)).toBe('中性')
    expect(sourceScore({ trust_score: 101 })).toBeNull()
  })

  it('住宅样例的三个场景都与原站一致', () => {
    expect(sceneRatings(residential).map(({ score }) => score)).toEqual([10, 10, 10])
  })

  it('应用地区限制，隐藏原站不评估的 IPv6 和公共服务', () => {
    expect(sceneRatings({ ...residential, countryCode: 'HK', registered_country_code: 'HK' }).map(({ score }) => score))
      .toEqual([0, 10, 5])
    expect(sceneRatings({ ...residential, ip: '2606:4700:4700::1111' })).toEqual([])
    expect(sceneRatings({ ...residential, is_public_service: true })).toEqual([])
  })
})
