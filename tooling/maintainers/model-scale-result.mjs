// TS7056 is the expected serialization ceiling only for inferred exports.
export function acceptedCompilerSample(mode, { compilerStatus, failedSamples }) {
  if (compilerStatus === 'passed') return failedSamples?.length === 0
  return mode === 'inferred' && compilerStatus === 'failed' && Array.isArray(failedSamples) &&
    failedSamples.length > 0 && failedSamples.every(sample =>
      ['typecheck', 'declaration-emit'].includes(sample.phase) && sample.status === 'failed' &&
      Array.isArray(sample.diagnostics) && sample.diagnostics.length > 0 &&
      sample.diagnostics.every(diagnostic => diagnostic.code === 7056))
}
