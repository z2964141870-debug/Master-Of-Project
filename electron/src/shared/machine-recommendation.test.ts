import { describe, it, expect } from 'vitest'
import { recommendMachine } from './machine-recommendation'

describe('recommendMachine', () => {
  const hp = { id: 'hp', name: 'HP 3090', gpuVendor: 'nvidia' as const, vramGib: 24, gpuTelemetryHealthy: true, gpuUtilizationPct: 6, diskFreeGib: 278 }
  const wsl = { id: 'wsl', name: 'Dorm WSL2', gpuVendor: 'amd' as const, vramGib: 16, gpuTelemetryHealthy: true, gpuUtilizationPct: 10, diskFreeGib: 941 }

  it('prefers NVIDIA host for CUDA training', () => {
    const rec = recommendMachine([wsl, hp], 'cuda_training')
    expect(rec.machineId).toBe('hp')
    expect(rec.uncertain).toBe(false)
  })

  it('flags uncertainty when no healthy NVIDIA telemetry exists', () => {
    const rec = recommendMachine([wsl], 'cuda_training')
    expect(rec.uncertain).toBe(true)
  })

  it('prefers roomy AMD/WSL2 host for light dev and archiving', () => {
    const rec = recommendMachine([hp, wsl], 'light_dev')
    expect(rec.machineId).toBe('wsl')
  })

  it('handles empty profile list gracefully', () => {
    const rec = recommendMachine([], 'simulation')
    expect(rec.machineId).toBeNull()
    expect(rec.uncertain).toBe(true)
  })
})
