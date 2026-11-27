import { generateUboatTextures, type UboatTextures } from './uboatTextures.ts';

export interface TextureWorkerRequest {
  readonly requestId: number;
  readonly paintSize: number;
}

export interface TextureWorkerResponse {
  readonly requestId: number;
  readonly paintSize: number;
  readonly textures: UboatTextures;
}

/**
 * Off-main-thread procedural texture generator for the Type VIIC.
 * Transfers underlying ArrayBuffers back to the main thread with zero copy;
 * caching lives on the main thread so transferred buffers are never retained here.
 */
self.addEventListener('message', (event: MessageEvent<TextureWorkerRequest>) => {
  const { requestId, paintSize } = event.data;
  const textures = generateUboatTextures(paintSize, false);
  const transfer: Transferable[] = [
    textures.paint.albedo.buffer,
    textures.paint.normal.buffer,
    textures.paint.orm.buffer,
    textures.wood.albedo.buffer,
    textures.wood.normal.buffer,
    textures.wood.orm.buffer,
    textures.palette.albedo.buffer,
    textures.palette.normal.buffer,
    textures.palette.orm.buffer,
    textures.detail.data.buffer,
  ];
  const response: TextureWorkerResponse = { requestId, paintSize, textures };
  self.postMessage(response, { transfer });
});
