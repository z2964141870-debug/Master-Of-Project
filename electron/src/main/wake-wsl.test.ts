import { describe, expect, it } from 'vitest'
import { validateWakeSshHost, validateWakeWslDistro } from '../shared/wake-wsl'

describe('wake-wsl validators', () => {
  it('accepts safe SSH hosts and WSL distro names', () => {
    expect(validateWakeSshHost('win-host')).toBe('win-host')
    expect(validateWakeSshHost('user@100.64.0.10')).toBe('user@100.64.0.10')
    expect(validateWakeWslDistro('Ubuntu-24.04')).toBe('Ubuntu-24.04')
    expect(validateWakeSshHost('')).toBeNull()
    expect(validateWakeWslDistro(null)).toBeNull()
  })

  it('rejects shell metacharacters and leading-dash option injection', () => {
    for (const bad of ['-oProxyCommand=id', 'host;whoami', 'host name', '$(id)', '../bad']) {
      expect(() => validateWakeSshHost(bad)).toThrow()
      expect(() => validateWakeWslDistro(bad)).toThrow()
    }
  })
})
