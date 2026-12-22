export function buildTarget(args, fallback = process.env.CARGO_BUILD_TARGET) {
  const index = args.indexOf('--target')
  if (index < 0) return fallback
  const value = args[index + 1]
  if (!value?.trim() || value.startsWith('-')) throw Error('--target 需要 Rust 目标三元组')
  return value
}
