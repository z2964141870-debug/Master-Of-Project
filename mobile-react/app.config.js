module.exports = ({ config }) => {
  const variant = process.env.AGENTSDOCK_APP_VARIANT
  if (!variant || variant === 'production') return config
  if (variant !== 'development') throw new Error(`Unknown AgentsDock app variant: ${variant}`)

  return {
    ...config,
    name: 'AgentsDock AG',
    scheme: 'agentsdock-ag',
    ios: {
      ...config.ios,
      bundleIdentifier: `${config.ios.bundleIdentifier}.dev`,
    },
    android: {
      ...config.android,
      versionCode: Math.max(config.android.versionCode ?? 0, 14),
      package: `${config.android.package}.ag`,
    },
  }
}
