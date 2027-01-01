export type TaskWorkload = 'cuda_training' | 'simulation' | 'light_dev'

export interface MachineSummary {
  id: string
  name: string
  gpuVendor: 'nvidia' | 'amd' | 'unknown'
  vramGib: number | null
  gpuTelemetryHealthy: boolean
  gpuUtilizationPct: number | null
  diskFreeGib?: number | null
}

export interface MachineRecommendation {
  machineId: string | null
  machineName: string | null
  headlineZh: string
  headlineEn: string
  reasonZh: string
  reasonEn: string
  uncertain: boolean
}

export function recommendMachine(machines: MachineSummary[], workload: TaskWorkload): MachineRecommendation {
  if (!machines.length) {
    return {
      machineId: null,
      machineName: null,
      headlineZh: '暂无可用机器档案',
      headlineEn: 'No machine profiles available',
      reasonZh: '先连接至少一台服务器再做推荐。',
      reasonEn: 'Connect at least one server first.',
      uncertain: true
    }
  }

  const scored = machines.map(m => {
    let score = 0
    if (workload === 'cuda_training') {
      if (m.gpuVendor === 'nvidia') score += 50
      if (m.gpuVendor === 'amd') score -= 20
    } else if (workload === 'simulation') {
      if (m.gpuVendor === 'nvidia') score += 25
      if (m.gpuVendor === 'amd') score += 20
    } else {
      if ((m.diskFreeGib ?? 0) > 200) score += 20
      if (m.gpuVendor === 'amd') score += 10
    }
    if (m.vramGib !== null) score += Math.min(m.vramGib, 48)
    if (m.gpuTelemetryHealthy) score += 15
    if (m.gpuUtilizationPct !== null) score += Math.max(0, Math.round((100 - m.gpuUtilizationPct) * 0.2))
    return { m, score }
  })

  scored.sort((a, b) => b.score - a.score)
  const best = scored[0].m
  const uncertain = !best.gpuTelemetryHealthy || best.gpuVendor === 'unknown'

  if (workload === 'cuda_training') {
    if (best.gpuVendor !== 'nvidia') {
      return {
        machineId: best.id,
        machineName: best.name,
        headlineZh: '暂不能确定主力训练机',
        headlineEn: 'Cannot confirm CUDA training host',
        reasonZh: '未看到可用的 NVIDIA 显卡遥测，请先刷新设备状态。',
        reasonEn: 'No healthy NVIDIA GPU telemetry found. Refresh status first.',
        uncertain: true
      }
    }
    return {
      machineId: best.id,
      machineName: best.name,
      headlineZh: `建议用 ${best.name} 跑 CUDA 训练`,
      headlineEn: `Use ${best.name} for CUDA training`,
      reasonZh: best.gpuTelemetryHealthy
        ? '具备 NVIDIA 显存与正常遥测，适合主力训练。'
        : '虽然是 NVIDIA 卡，但当前遥测不可用，开跑前先复查显卡状态。',
      reasonEn: best.gpuTelemetryHealthy
        ? 'NVIDIA VRAM and live telemetry are healthy.'
        : 'NVIDIA host detected, but telemetry is unavailable — verify GPU first.',
      uncertain
    }
  }

  if (workload === 'simulation') {
    return {
      machineId: best.id,
      machineName: best.name,
      headlineZh: `推荐先在 ${best.name} 跑仿真`,
      headlineEn: `Try ${best.name} for simulation`,
      reasonZh: best.gpuVendor === 'amd'
        ? '磁盘充裕且支持 ROCm/Warp，适合分担中轻仿真。'
        : '算力与显存余量充足，适合 MuJoCo/Warp 仿真。',
      reasonEn: best.gpuVendor === 'amd'
        ? 'Ample disk and ROCm/Warp support for simulation offload.'
        : 'Strong compute and VRAM headroom for simulation.',
      uncertain
    }
  }

  return {
    machineId: best.id,
    machineName: best.name,
    headlineZh: `推荐在 ${best.name} 做日常开发或归档`,
    headlineEn: `Use ${best.name} for light dev or archiving`,
    reasonZh: (best.diskFreeGib ?? 0) > 200
      ? '剩余磁盘空间充裕，不抢占主力训练机资源。'
      : '当前负载较低，适合日常调试与代码整理。',
    reasonEn: (best.diskFreeGib ?? 0) > 200
      ? 'Plenty of free disk space without tying up the primary training box.'
      : 'Lower load and suitable for daily development.',
    uncertain
  }
}
