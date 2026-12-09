// The common translation suite supplies real OCR, windows and an isolated data
// directory. Provider mode blocks network access and tests executable plugins.
if (!process.argv.includes('--providers')) process.argv.push('--providers')
await import('./verify-translation.mjs')
