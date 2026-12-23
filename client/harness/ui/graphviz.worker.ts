import { instance } from '@viz-js/viz';

// Layout can be expensive even for small graphs. The viewer terminates the
// worker on timeout or unmount, including when a virtual chat row scrolls out.
self.onmessage = async ({ data }: MessageEvent<string>) => {
  try {
    const viz = await instance();
    self.postMessage(viz.renderString(data, { format: 'svg' }));
  } catch {
    self.postMessage(null);
  }
};
