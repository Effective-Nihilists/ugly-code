// Only these fixed runtime messages may leave the isolated preview.
export const launchErrors = [
  'WebGPU unavailable',
  'WebGPU presentation unavailable',
  'This fallback requires WebGPU on localhost or HTTPS.',
  'No compatible wasm32 graph for this browser',
  'Nothing arrived for 30 seconds',
  'Unsupported Studio ABI version',
  'Missing library plan',
  'Asset integrity failure',
  'Missing asset integrity',
  'Invalid release integrity',
  'Response too large',
  'Load failed',
  'Failed to fetch',
  'Out of memory',
  'Other startup error',
] as const;
