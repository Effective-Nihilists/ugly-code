/// <reference types="@webgpu/types" />
import { viewProjection } from 'ugly-game/mat4';
import type { UgmMesh } from '../native/ugmModel';

const shader = `
struct Varyings {
 @builtin(position) pos: vec4f,
 @location(0) normal: vec3f,
 @location(1) uv: vec2f,
}
@group(0) @binding(0) var<uniform> camera: mat4x4f;
@group(0) @binding(1) var albedo: texture_2d<f32>;
@group(0) @binding(2) var filt: sampler;
@vertex fn vertex(@location(0) position:vec3f,@location(1) normal:vec3f,@location(2) uv:vec2f)->Varyings{
 return Varyings(camera * vec4f(position,1.0),normal,uv);
}
@fragment fn fragment(v:Varyings)->@location(0) vec4f {
 let n=normalize(v.normal);
 let diffuse=0.46+0.66*max(dot(n,normalize(vec3f(-0.45,0.75,-0.6))),0.0);
 let color=textureSample(albedo,filt,v.uv).rgb;
 return vec4f(pow(color*diffuse,vec3f(1.0/2.2)),1.0);
}`;

export async function createRenderer(
  canvas: HTMLCanvasElement,
  mesh: UgmMesh,
  signal: AbortSignal,
  onError: (s: string) => void,
) {
  const adapter =
    'gpu' in navigator ? await navigator.gpu.requestAdapter() : null;
  const context = canvas.getContext('webgpu');
  if (!adapter || !context)
    throw new Error(
      'WebGPU is unavailable. Open this model on a WebGPU capable device.',
    );
  signal.throwIfAborted();
  const device = await adapter.requestDevice();
  if (signal.aborted) {
    device.destroy();
    signal.throwIfAborted();
  }
  const dispose = () => {
    context.unconfigure();
    device.destroy();
  };
  signal.addEventListener('abort', dispose, { once: true });
  void device.lost.then(() => {
    if (!signal.aborted) onError('WebGPU device lost. Reopen the model.');
  });
  try {
    const format = navigator.gpu.getPreferredCanvasFormat();
    context.configure({ device, format });
    const module = device.createShaderModule({ code: shader });
    const pipeline = await device.createRenderPipelineAsync({
      layout: 'auto',
      vertex: {
        module,
        entryPoint: 'vertex',
        buffers: [
          {
            arrayStride: 32,
            attributes: [
              { shaderLocation: 0, offset: 0, format: 'float32x3' },
              { shaderLocation: 1, offset: 12, format: 'float32x3' },
              { shaderLocation: 2, offset: 24, format: 'float32x2' },
            ],
          },
        ],
      },
      fragment: { module, entryPoint: 'fragment', targets: [{ format }] },
      depthStencil: {
        format: 'depth24plus',
        depthWriteEnabled: true,
        depthCompare: 'less',
      },
    });
    signal.throwIfAborted();
    const buffer = (bytes: ArrayBuffer, usage: number) => {
      const b = device.createBuffer({
        size: bytes.byteLength,
        usage: usage | GPUBufferUsage.COPY_DST,
      });
      device.queue.writeBuffer(b, 0, bytes);
      return b;
    };
    const vertices = buffer(mesh.vertices.buffer, GPUBufferUsage.VERTEX);
    const indices = buffer(mesh.indices.buffer, GPUBufferUsage.INDEX);
    const camera = device.createBuffer({
      size: 64,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const bitmap = mesh.texture ? await createImageBitmap(mesh.texture) : null;
    let texture: GPUTexture;
    try {
      signal.throwIfAborted();
      if (bitmap && (bitmap.width > 4096 || bitmap.height > 4096))
        throw new Error('Texture exceeds preview limits.');
      const size = [bitmap?.width ?? 1, bitmap?.height ?? 1] as const;
      texture = device.createTexture({
        size,
        format: 'rgba8unorm-srgb',
        usage:
          GPUTextureUsage.TEXTURE_BINDING |
          GPUTextureUsage.COPY_DST |
          GPUTextureUsage.RENDER_ATTACHMENT,
      });
      if (bitmap)
        device.queue.copyExternalImageToTexture(
          { source: bitmap },
          { texture },
          size,
        );
      else
        device.queue.writeTexture(
          { texture },
          new Uint8Array([219, 224, 237, 255]),
          {},
          size,
        );
    } finally {
      bitmap?.close();
    }
    const group = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: camera } },
        { binding: 1, resource: texture.createView() },
        {
          binding: 2,
          resource: device.createSampler({
            magFilter: 'linear',
            minFilter: 'linear',
            addressModeU: 'repeat',
            addressModeV: 'repeat',
          }),
        },
      ],
    });
    let depth: GPUTexture | undefined;
    return (yaw: number, pitch: number, zoom: number) => {
      if (signal.aborted || !canvas.clientWidth || !canvas.clientHeight) return;
      const scale = Math.min(
        window.devicePixelRatio,
        2,
        3072 / Math.max(canvas.clientWidth, canvas.clientHeight),
      );
      const w = Math.max(1, Math.round(canvas.clientWidth * scale)),
        h = Math.max(1, Math.round(canvas.clientHeight * scale));
      if (!depth || canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
        depth?.destroy();
        depth = device.createTexture({
          size: [w, h],
          format: 'depth24plus',
          usage: GPUTextureUsage.RENDER_ATTACHMENT,
        });
      }
      const d = (2.65 * Math.max(1, h / w)) / zoom,
        r = d * Math.cos(pitch);
      const matrix = viewProjection(
        [r * Math.sin(yaw), d * Math.sin(pitch), -r * Math.cos(yaw)],
        [0, 0, 0],
        Math.PI / 4,
        w / h,
        0.01,
        d + 3,
      );
      device.queue.writeBuffer(camera, 0, new Float32Array(matrix));
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginRenderPass({
        colorAttachments: [
          {
            view: context.getCurrentTexture().createView(),
            loadOp: 'clear',
            storeOp: 'store',
            clearValue: [0.075, 0.09, 0.125, 1],
          },
        ],
        depthStencilAttachment: {
          view: depth.createView(),
          depthClearValue: 1,
          depthLoadOp: 'clear',
          depthStoreOp: 'discard',
        },
      });
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, group);
      pass.setVertexBuffer(0, vertices);
      pass.setIndexBuffer(indices, 'uint32');
      pass.drawIndexed(mesh.indices.length);
      pass.end();
      device.queue.submit([encoder.finish()]);
    };
  } catch (err) {
    signal.removeEventListener('abort', dispose);
    if (!signal.aborted) dispose();
    throw err;
  }
}
